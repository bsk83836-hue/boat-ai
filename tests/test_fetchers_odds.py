from __future__ import annotations

import unittest
from unittest.mock import patch

from scripts.fetchers import (
    FetchResult,
    _date_parts,
    _odds_records,
    load_and_match_races,
)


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
            {("02", "3"): [{"combination": "1-2-3", "odds": 45.6}]},
        )


    def test_odds_records_rejects_rows_from_a_different_date(self):
        data = {
            "odds": [
                {
                    "date": "2026-12-17",
                    "stadium_number": 1,
                    "number": 1,
                    "trifecta_odds": {"1": {"2": {"3": 12.5}}},
                }
            ]
        }
        self.assertEqual(_odds_records(data, expected_date="20261218"), {})

    def test_odds_records_accepts_rows_for_the_requested_date(self):
        data = {
            "odds": [
                {
                    "date": "2026-12-18",
                    "stadium_number": 1,
                    "number": 1,
                    "trifecta_odds": {"1": {"2": {"3": 12.5}}},
                }
            ]
        }
        self.assertEqual(
            _odds_records(data, expected_date="20261218"),
            {("01", "1"): {"1": {"2": {"3": 12.5}}}},
        )

    def test_odds_records_ignores_rows_without_odds(self):
        self.assertEqual(
            _odds_records([{"stadium_number": 1, "race_number": 1}]),
            {},
        )

    @patch("scripts.fetchers.fetch_json")
    def test_explicit_date_matches_entries_preview_and_odds(self, fetch_json):
        program = {
            "programs": {
                "stadiums": {
                    "01": {
                        "races": {
                            "1": {"racers": {"1": {"name": "選手A"}}}
                        }
                    }
                }
            }
        }
        preview = {
            "previews": [
                {"stadium_number": "01", "number": "1", "weather": "晴"}
            ]
        }
        odds = {
            "odds": [
                {
                    "date": "2026-12-18",
                    "stadium_number": 1,
                    "number": 1,
                    "trifecta_odds": {"1": {"2": {"3": 12.5}}},
                }
            ]
        }
        payloads = {"entries": program, "preview": preview, "odds": odds}

        def fake_fetch(url, source, timeout=15):
            return FetchResult(source, url, "2026-12-18T00:00:00+00:00", True, 200, data=payloads[source])

        fetch_json.side_effect = fake_fetch
        bundles, fetches = load_and_match_races("20261218")

        self.assertEqual(len(bundles), 1)
        self.assertEqual(bundles[0].race_id, "20261218-01-01")
        self.assertEqual(bundles[0].entries, {"1": {"name": "選手A"}})
        self.assertEqual(bundles[0].preview["weather"], "晴")
        self.assertEqual(bundles[0].trifecta_odds, {"1": {"2": {"3": 12.5}}})
        self.assertEqual(bundles[0].sources_used, ["entries", "preview", "odds"])
        self.assertEqual([call.args[1] for call in fetch_json.call_args_list], ["entries", "preview", "odds"])
        self.assertTrue(all("/2026/20261218.json" in call.args[0] for call in fetch_json.call_args_list))
        self.assertEqual(len(fetches), 3)

    @patch("scripts.fetchers.fetch_json")
    def test_embedded_program_trifecta_odds_are_used_when_separate_feed_is_empty(self, fetch_json):
        program = {
            "programs": {
                "stadiums": {
                    "01": {
                        "races": {
                            "1": {
                                "racers": {"1": {"name": "選手A"}},
                                "odds": {"trifecta": {"1": {"2": {"3": 12.5}}}},
                            }
                        }
                    }
                }
            }
        }
        payloads = {
            "entries": program,
            "preview": {"previews": []},
            "odds": [],
        }

        def fake_fetch(url, source, timeout=15):
            return FetchResult(source, url, "2026-12-18T00:00:00+00:00", True, 200, data=payloads[source])

        fetch_json.side_effect = fake_fetch
        bundles, _ = load_and_match_races("20261218")

        self.assertEqual(len(bundles), 1)
        self.assertEqual(bundles[0].trifecta_odds, {"1": {"2": {"3": 12.5}}})
        self.assertEqual(bundles[0].sources_used, ["entries", "odds"])

    @patch("scripts.fetchers.fetch_json")
    def test_missing_odds_remain_none_and_are_not_marked_as_used(self, fetch_json):
        program = {
            "stadiums": {
                "01": {"races": {"1": {"racers": {"1": {"name": "選手A"}}}}
                }
            }
        }
        payloads = {
            "entries": program,
            "preview": {"previews": []},
            "odds": [],
        }

        def fake_fetch(url, source, timeout=15):
            return FetchResult(source, url, "2026-12-18T00:00:00+00:00", True, 200, data=payloads[source])

        fetch_json.side_effect = fake_fetch
        bundles, _ = load_and_match_races("20261218")

        self.assertEqual(len(bundles), 1)
        self.assertIsNone(bundles[0].trifecta_odds)
        self.assertEqual(bundles[0].sources_used, ["entries"])

    @patch("scripts.fetchers.fetch_json")
    def test_missing_program_returns_no_races(self, fetch_json):
        def fake_fetch(url, source, timeout=15):
            return FetchResult(source, url, "2026-12-18T00:00:00+00:00", False, 404, error="HTTP 404")

        fetch_json.side_effect = fake_fetch
        bundles, fetches = load_and_match_races("20261218")

        self.assertEqual(bundles, [])
        self.assertEqual([item.source for item in fetches], ["entries", "preview", "odds"])


if __name__ == "__main__":
    unittest.main()
