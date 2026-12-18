from __future__ import annotations

import json
import unittest
import urllib.error
from unittest.mock import patch

from scripts.gemini_review import (
    DEFAULT_MODEL, REVIEW_SCHEMA, _validate_review, build_fact_index,
    build_review_prompt, review_race,
)


class GeminiReviewTests(unittest.TestCase):
    def setUp(self):
        self.race = {
            "race_id": "20261218-01-01",
            "entries": {
                "1": {"entry_number": 1, "name": "選手A", "rank_number_source": "A1",
                      "national_win_rate": 6.2, "flying_count_source": "F0"}
            },
            "preview": {"wind_speed_source": "4m", "wave_height_source": "3cm",
                        "racers": {"1": {"course_number": 2, "start_timing_source": "F.04",
                                         "exhibition_time_source": "6.70"}}},
            "trifecta_odds": {"must_not_send": True},
        }
        self.prediction = {"strategy": "イン崩れ警戒", "picks": ["2-3-4"]}

    def _review(self):
        return {
            "agreement": "partial", "race_shape": "イン崩れ警戒", "inside_risk": "high",
            "top_threats": [{"analysis": "選手A", "fact_ids": ["L1.name", "L1.actual_course"]}],
            "winning_paths": [{"path": "差し", "condition": "スタート優位",
                               "fact_ids": ["L1.exhibition_start"]}],
            "evidence": [{"statement": "展示STはF.04", "fact_ids": ["L1.exhibition_start"]}],
            "missing_data": ["オッズ"], "confidence": "medium", "critique": "追加確認が必要。",
        }

    @staticmethod
    def _response(payload):
        class FakeResponse:
            def __enter__(self): return self
            def __exit__(self, *args): return False
            def read(self): return json.dumps(payload, ensure_ascii=False).encode("utf-8")
        return FakeResponse()

    def _success_payload(self):
        return {"candidates": [{"content": {"parts": [{"text": json.dumps(self._review(), ensure_ascii=False)}]}}]}

    def test_fact_index_preserves_source_format_and_course(self):
        facts = build_fact_index(self.race)
        self.assertEqual(facts["L1.exhibition_start"]["value"], "F.04")
        self.assertEqual(facts["L1.actual_course"]["value"], 2)
        self.assertEqual(facts["weather.wind_speed"]["value"], "4m")

    def test_prompt_includes_fact_index_and_excludes_odds(self):
        prompt = build_review_prompt(self.race, self.prediction)
        self.assertIn("L1.exhibition_start", prompt)
        self.assertIn("F.04", prompt)
        self.assertIn("イン崩れ警戒", prompt)
        self.assertNotIn("must_not_send", prompt)
        self.assertIn("fact_ids", prompt)

    def test_schema_requires_fact_ids(self):
        self.assertIn("fact_ids", REVIEW_SCHEMA["properties"]["evidence"]["items"]["properties"])

    def test_validation_rejects_unknown_fact_ids(self):
        review = self._review()
        review["evidence"][0]["fact_ids"] = ["L1.fake_field"]
        valid, reason = _validate_review(review, set(build_fact_index(self.race)))
        self.assertFalse(valid)
        self.assertIn("unknown fact_ids", reason)

    def test_validation_rejects_missing_fact_ids(self):
        review = self._review()
        review["evidence"][0]["fact_ids"] = []
        valid, reason = _validate_review(review, set(build_fact_index(self.race)))
        self.assertFalse(valid)
        self.assertIn("needs fact_ids", reason)

    def test_validation_rejects_numeric_claim_not_in_cited_fact(self):
        review = self._review()
        review["evidence"][0]["statement"] = "全国勝率は2.10である"
        facts = build_fact_index(self.race)
        valid, reason = _validate_review(review, set(facts), facts)
        self.assertFalse(valid)
        self.assertIn("2.1", reason)

    def test_validation_accepts_numeric_claim_from_cited_fact(self):
        review = self._review()
        review["evidence"][0]["statement"] = "展示STはF.04である"
        facts = build_fact_index(self.race)
        valid, reason = _validate_review(review, set(facts), facts)
        self.assertTrue(valid, reason)

    def test_validation_normalizes_trailing_zeroes(self):
        review = self._review()
        review["evidence"][0]["statement"] = "全国勝率は6.20である"
        review["evidence"][0]["fact_ids"] = ["L1.national_win_rate"]
        facts = build_fact_index(self.race)
        valid, reason = _validate_review(review, set(facts), facts)
        self.assertTrue(valid, reason)

    def test_validation_accepts_one_decimal_rounding(self):
        review = self._review()
        review["evidence"][0]["statement"] = "全国勝率は6.2である"
        review["evidence"][0]["fact_ids"] = ["L1.national_win_rate"]
        facts = build_fact_index(self.race)
        valid, reason = _validate_review(review, set(facts), facts)
        self.assertTrue(valid, reason)

    def test_validation_still_rejects_unrelated_rounded_number(self):
        review = self._review()
        review["evidence"][0]["statement"] = "全国勝率は6.3である"
        review["evidence"][0]["fact_ids"] = ["L1.national_win_rate"]
        facts = build_fact_index(self.race)
        valid, reason = _validate_review(review, set(facts), facts)
        self.assertFalse(valid)

    def test_validation_accepts_known_fact_ids(self):
        valid, reason = _validate_review(self._review(), set(build_fact_index(self.race)))
        self.assertTrue(valid, reason)

    def test_missing_key_skips_without_network(self):
        with patch.dict("os.environ", {}, clear=True):
            result = review_race(self.race, self.prediction, api_key="")
        self.assertEqual(result["status"], "skipped")

    @patch("scripts.gemini_review.urllib.request.urlopen")
    def test_successful_json_response(self, urlopen):
        urlopen.return_value = self._response(self._success_payload())
        result = review_race(self.race, self.prediction, api_key="test-key")
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["model"], DEFAULT_MODEL)
        self.assertEqual(result["review"]["race_shape"], "イン崩れ警戒")
        self.assertEqual(result["attempts"], 1)
        request = urlopen.call_args.args[0]
        self.assertEqual(request.get_header("X-goog-api-key"), "test-key")
        self.assertNotIn("test-key", request.data.decode("utf-8"))
        body = json.loads(request.data.decode("utf-8"))
        self.assertEqual(body["generationConfig"]["responseJsonSchema"], REVIEW_SCHEMA)

    @patch("scripts.gemini_review.time.sleep")
    @patch("scripts.gemini_review.urllib.request.urlopen")
    def test_retries_fact_validation_failure_with_correction_prompt(self, urlopen, _sleep):
        invalid = self._review()
        invalid["evidence"][0]["fact_ids"] = ["L1.not_a_real_fact"]
        urlopen.side_effect = [
            self._response({"candidates": [{"content": {"parts": [{"text": json.dumps(invalid, ensure_ascii=False)}]}}]}),
            self._response(self._success_payload()),
        ]
        result = review_race(self.race, self.prediction, api_key="test-key")
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["attempts"], 2)
        self.assertEqual(urlopen.call_count, 2)
        second_body = json.loads(urlopen.call_args_list[1].args[0].data.decode("utf-8"))
        self.assertIn("却下理由", second_body["contents"][0]["parts"][0]["text"])
        self.assertIn("L1.not_a_real_fact", second_body["contents"][0]["parts"][0]["text"])

    @patch("scripts.gemini_review.time.sleep")
    @patch("scripts.gemini_review.urllib.request.urlopen")
    def test_retries_http_503_once_then_succeeds(self, urlopen, _sleep):
        urlopen.side_effect = [
            urllib.error.HTTPError("https://example.invalid", 503, "busy", {}, None),
            self._response(self._success_payload()),
        ]
        result = review_race(self.race, self.prediction, api_key="test-key")
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["attempts"], 2)
        self.assertEqual(urlopen.call_count, 2)

    @patch("scripts.gemini_review.time.sleep")
    @patch("scripts.gemini_review.urllib.request.urlopen")
    def test_retries_503_twice_then_succeeds(self, urlopen, _sleep):
        urlopen.side_effect = [
            urllib.error.HTTPError("https://example.invalid", 503, "busy", {}, None),
            urllib.error.HTTPError("https://example.invalid", 503, "busy", {}, None),
            self._response(self._success_payload()),
        ]
        result = review_race(self.race, self.prediction, api_key="test-key")
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["attempts"], 3)
        self.assertEqual(urlopen.call_count, 3)

    @patch("scripts.gemini_review.time.sleep")
    @patch("scripts.gemini_review.urllib.request.urlopen")
    def test_retries_timeout_once_then_succeeds(self, urlopen, _sleep):
        urlopen.side_effect = [TimeoutError("temporary timeout"), self._response(self._success_payload())]
        result = review_race(self.race, self.prediction, api_key="test-key")
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["attempts"], 2)
        self.assertEqual(urlopen.call_count, 2)

    @patch("scripts.gemini_review.urllib.request.urlopen")
    def test_invalid_model_response_is_reported(self, urlopen):
        urlopen.return_value = self._response({"candidates": [{"content": {"parts": [{"text": "not-json"}]}}]})
        result = review_race(self.race, self.prediction, api_key="test-key")
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["reason"], "Gemini response was not valid JSON")
        self.assertEqual(result["attempts"], 1)


if __name__ == "__main__":
    unittest.main()
