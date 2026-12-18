from __future__ import annotations

import json
import unittest
import urllib.error
from unittest.mock import patch

from scripts.gemini_review import (
    DEFAULT_MODEL,
    build_review_prompt,
    review_race,
)


class GeminiReviewTests(unittest.TestCase):
    def setUp(self):
        self.race = {
            "race_id": "20261218-01-01",
            "date_jst": "20261218",
            "stadium_code": "01",
            "race_no": "1",
            "entries": {"1": {"name": "選手A", "course": 2, "national_win_rate": 6.2}},
            "preview": {"wind_speed": 4, "wave_height": 3},
            "trifecta_odds": {"must_not_send": True},
        }
        self.prediction = {"strategy": "イン崩れ警戒", "picks": ["2-3-4"]}

    @staticmethod
    def _response(payload):
        class FakeResponse:
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
            def read(self):
                return json.dumps(payload, ensure_ascii=False).encode("utf-8")
        return FakeResponse()

    def _success_payload(self):
        return {
            "candidates": [{
                "content": {"parts": [{"text": json.dumps({
                    "race_shape": "混戦",
                    "inside_risk": "medium",
                    "evidence": ["風速4m"],
                    "missing_data": ["展示タイム"],
                }, ensure_ascii=False)}]}
            }]
        }

    def test_prompt_keeps_course_and_prediction_and_excludes_odds(self):
        prompt = build_review_prompt(self.race, self.prediction)
        self.assertIn('"course":2', prompt)
        self.assertIn("イン崩れ警戒", prompt)
        self.assertNotIn("must_not_send", prompt)
        self.assertIn("オッズは入力されていない", prompt)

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
        self.assertEqual(result["review"]["race_shape"], "混戦")
        self.assertEqual(result["attempts"], 1)
        request = urlopen.call_args.args[0]
        self.assertEqual(request.get_header("X-goog-api-key"), "test-key")
        self.assertNotIn("test-key", request.data.decode("utf-8"))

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
    def test_retries_timeout_once_then_succeeds(self, urlopen, _sleep):
        urlopen.side_effect = [
            TimeoutError("temporary timeout"),
            self._response(self._success_payload()),
        ]
        result = review_race(self.race, self.prediction, api_key="test-key")
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["attempts"], 2)
        self.assertEqual(urlopen.call_count, 2)

    @patch("scripts.gemini_review.urllib.request.urlopen")
    def test_invalid_model_response_is_reported(self, urlopen):
        urlopen.return_value = self._response({
            "candidates": [{"content": {"parts": [{"text": "not-json"}]}}]
        })
        result = review_race(self.race, self.prediction, api_key="test-key")
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["reason"], "Gemini response was not valid JSON")
        self.assertEqual(result["attempts"], 1)


if __name__ == "__main__":
    unittest.main()
