from __future__ import annotations

import unittest

from scripts.prediction_engine import build_prediction, _percentile_scores


class PredictionEngineTests(unittest.TestCase):
    def test_actual_course_is_taken_from_preview_not_lane(self):
        race = {
            "race_id": "R1",
            "entries": {
                str(i): {"entry_number": i, "name": f"艇{i}", "national_win_rate": 5 + i}
                for i in range(1, 7)
            },
            "preview": {"racers": {
                "1": {"course_number": 3, "start_timing": 0.10, "exhibition_time": 6.60},
                "2": {"course_number": 1, "start_timing": 0.15, "exhibition_time": 6.70},
                "3": {"course_number": 2, "start_timing": 0.12, "exhibition_time": 6.65},
            }},
        }
        result = build_prediction(race)
        mapping = {x["lane"]: x["actual_course"] for x in result["course_mapping"]}
        self.assertEqual(mapping[1], 3)
        self.assertEqual(mapping[2], 1)
        self.assertIn(result["inside_risk"], {"高め", "注意", "現データでは強い崩れ根拠なし"})

    def test_missing_course_is_not_assumed_to_be_lane_one(self):
        race = {"entries": {"1": {"entry_number": 1, "national_win_rate": 5.0}}}
        result = build_prediction(race)
        self.assertEqual(result["inside_risk"], "判定保留（実進入コース不明）")
        self.assertIsNone(result["course_mapping"][0]["actual_course"])

    def test_missing_metrics_are_not_imputed(self):
        race = {"entries": {"1": {"entry_number": 1}, "2": {"entry_number": 2}}}
        result = build_prediction(race)
        self.assertTrue(all(x["score"] is None for x in result["ranking"]))
        self.assertEqual([x["data_coverage"] for x in result["ranking"]], [0, 0])

    def test_lower_start_timing_gets_higher_relative_score(self):
        scores = _percentile_scores({"1": 0.20, "2": 0.10}, False)
        self.assertGreater(scores["2"], scores["1"])


if __name__ == "__main__":
    unittest.main()
