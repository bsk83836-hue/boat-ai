from __future__ import annotations

import unittest

from scripts.fetchers import _date_parts, _odds_records


class FetchersOddsTests(unittest.TestCase):
    def test_date_parts_accepts_yyyymmdd(self):
        self.assertEqual(_date_parts("20261218"), ("20261218", "2026"))

    def test_date_parts_rejects_invalid_date_format(self):
        with self.assertRaises(ValueError):
            _date_parts("2026-12-18")

    def test_odds_records_reads_nested_stadium_races(self):
        data = {
            "programs": {
                "stadiums": {
                    "01": {
                        "races": {
                            "1": {"odds": {"trifecta": [[1, 2, 3, 12.5]]}}
                        }
                    }
                }
            }
        }
        self.assertEqual(
            _odds_records(data),
            {("01", "1"): [[1, 2, 3, 12.5]]},
        )

    def test_odds_records_reads_flat_odds_list(self):
        data = {
            "odds": [
                {
                    "stadium_number": 2,
                    "race_number": 3,
                    "trifecta_odds": [{"combination": "1-2-3", "odds": 45.6}],
                }
            ]
        }
        self.assertEqual(
            _odds_records(data),
            {("2", "3"): [{"combination": "1-2-3", "odds": 45.6}]},
        )

    def test_odds_records_ignores_rows_without_odds(self):
        self.assertEqual(
            _odds_records([{"stadium_number": 1, "race_number": 1}]),
            {},
        )


if __name__ == "__main__":
    unittest.main()
