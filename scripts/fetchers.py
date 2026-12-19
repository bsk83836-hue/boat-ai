"""Read-only public BOAT RACE feed fetchers for the BOAT AI dry run.

This module never writes production files. It only downloads and normalizes source
records; missing fields remain None and are never inferred.
"""
from __future__ import annotations

from dataclasses import dataclass, asdict
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from typing import Any
import json
import urllib.request
import urllib.error

JST = ZoneInfo("Asia/Tokyo")
OPENAPI = "https://boatraceopenapi.github.io/api/v1"
PREVIEW = "https://boatraceopenapi.github.io/previews/v3"
ODDS = "https://lamrongol.github.io/BoatraceOdds/v3"


@dataclass
class FetchResult:
    source: str
    url: str
    fetched_at: str
    ok: bool
    status_code: int | None = None
    error: str | None = None
    data: Any = None


@dataclass
class RaceBundle:
    race_id: str
    date_jst: str
    stadium_code: str
    race_no: str
    entries: dict[str, Any] | None
    preview: dict[str, Any] | None
    trifecta_odds: Any
    sources_used: list[str]
    errors: list[str]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def fetch_json(url: str, source: str, timeout: int = 15) -> FetchResult:
    fetched_at = _now()
    request = urllib.request.Request(
        url, headers={"User-Agent": "BOAT-AI-dry-run/1.0", "Accept": "application/json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status = response.status
            raw = response.read()
        data = json.loads(raw.decode("utf-8"))
        return FetchResult(source, url, fetched_at, True, status, data=data)
    except urllib.error.HTTPError as exc:
        return FetchResult(source, url, fetched_at, False, exc.code, error=f"HTTP {exc.code}")
    except Exception as exc:
        return FetchResult(source, url, fetched_at, False, error=f"{type(exc).__name__}: {exc}")


def _date_parts(date_jst: str | None) -> tuple[str, str]:
    day = date_jst or datetime.now(JST).strftime("%Y%m%d")
    if len(day) != 8 or not day.isdigit():
        raise ValueError("date_jst must be YYYYMMDD")
    return day, day[:4]


def _stadiums(data: Any) -> dict:
    if not isinstance(data, dict):
        return {}
    programs = data.get("programs")
    if isinstance(programs, dict) and isinstance(programs.get("stadiums"), dict):
        return programs["stadiums"]
    value = data.get("stadiums")
    return value if isinstance(value, dict) else {}


def _race_key(stadium_number: Any, race_number: Any) -> tuple[str, str]:
    """Normalize numeric race identifiers across feeds (e.g. 1 and "01")."""
    try:
        stadium = f"{int(stadium_number):02d}"
    except (TypeError, ValueError):
        stadium = str(stadium_number)
    try:
        race = str(int(race_number))
    except (TypeError, ValueError):
        race = str(race_number)
    return stadium, race


def _odds_records(data: Any, expected_date: str | None = None) -> dict[tuple[str, str], Any]:
    out: dict[tuple[str, str], Any] = {}

    def add(sid: Any, rn: Any, race: Any) -> None:
        if not isinstance(race, dict):
            return
        # External odds records carry their own race date. When matching a
        # requested day, reject records from any other date rather than
        # accidentally attaching stale odds to today's same-numbered race.
        if expected_date is not None:
            expected_iso = f"{expected_date[:4]}-{expected_date[4:6]}-{expected_date[6:8]}"
            if race.get("date") != expected_iso:
                return
        odds = race.get("odds", {}).get("trifecta") if isinstance(race.get("odds"), dict) else None
        odds = odds or race.get("trifecta_odds")
        if odds is None and isinstance(race.get("odds"), dict):
            odds = race["odds"].get("trifecta_odds")
        if odds is not None:
            out[_race_key(race.get("stadium_number", sid), race.get("race_number", race.get("number", rn)))] = odds

    if isinstance(data, list):
        for row in data:
            if isinstance(row, dict):
                add(row.get("stadium_number"), row.get("race_number", row.get("number")), row)
    elif isinstance(data, dict):
        if isinstance(data.get("odds"), list):
            for row in data["odds"]:
                if isinstance(row, dict):
                    add(row.get("stadium_number"), row.get("race_number", row.get("number")), row)
        for sid, stadium in _stadiums(data).items():
            if isinstance(stadium, dict):
                for rn, race in (stadium.get("races") or {}).items():
                    add(sid, rn, race)
    return out


def load_and_match_races(date_jst: str | None = None) -> tuple[list[RaceBundle], list[FetchResult]]:
    """Return (race bundles, fetch logs); no writes and no inferred values."""
    day, year = _date_parts(date_jst)
    fetches: list[FetchResult] = []

    # Never substitute today's feed for an explicitly requested historical date.
    # That could label today's races with the requested date and corrupt race_id.
    program_urls = (
        [f"{OPENAPI}/{year}/{day}.json"]
        if date_jst is not None
        else [f"{OPENAPI}/today.json", f"{OPENAPI}/{year}/{day}.json"]
    )
    program = None
    for url in program_urls:
        result = fetch_json(url, "entries")
        fetches.append(result)
        if result.ok and _stadiums(result.data):
            program = result.data
            break

    preview_urls = (
        [f"{PREVIEW}/{year}/{day}.json"]
        if date_jst is not None
        else [f"{PREVIEW}/today.json", f"{PREVIEW}/{year}/{day}.json"]
    )
    preview = None
    for url in preview_urls:
        result = fetch_json(url, "preview")
        fetches.append(result)
        if result.ok and isinstance(result.data, dict):
            preview = result.data
            break

    odds_urls = (
        [f"{ODDS}/{year}/{day}.json"]
        if date_jst is not None
        else [f"{ODDS}/today.json", f"{ODDS}/{year}/{day}.json"]
    )
    odds_data = None
    for url in odds_urls:
        result = fetch_json(url, "odds")
        fetches.append(result)
        if result.ok:
            odds_data = result.data
            if _odds_records(odds_data):
                break

    if program is None:
        return [], fetches

    preview_by_key: dict[tuple[str, str], dict] = {}
    if isinstance(preview, dict) and isinstance(preview.get("previews"), list):
        for row in preview["previews"]:
            if isinstance(row, dict):
                preview_by_key[_race_key(row.get("stadium_number"), row.get("number"))] = row

    odds_by_key = _odds_records(odds_data, expected_date=day)
    bundles: list[RaceBundle] = []
    for sid, stadium in _stadiums(program).items():
        if not isinstance(stadium, dict):
            continue
        for rn, race in (stadium.get("races") or {}).items():
            if not isinstance(race, dict):
                continue
            key = _race_key(sid, rn)
            used = ["entries"]
            matched_preview = race.get("preview") if isinstance(race.get("preview"), dict) else preview_by_key.get(key)
            if matched_preview is not None:
                used.append("preview")
            matched_odds = odds_by_key.get(key)
            # The primary BOAT RACE Open API may already include trifecta odds
            # inside each program race. Prefer that real feed value when the
            # separate odds feed has no matching record; never infer missing odds.
            if matched_odds is None and isinstance(race.get("odds"), dict):
                matched_odds = race["odds"].get("trifecta")
            if matched_odds is not None:
                used.append("odds")
            bundles.append(RaceBundle(
                race_id=f"{day}-{int(sid):02d}-{int(rn):02d}",
                date_jst=day,
                stadium_code=str(sid),
                race_no=str(rn),
                entries=race.get("racers") if isinstance(race.get("racers"), dict) else None,
                preview=matched_preview,
                trifecta_odds=matched_odds,
                sources_used=used,
                errors=[]
            ))
    return bundles, fetches


def to_dict(value: Any) -> Any:
    if hasattr(value, "__dataclass_fields__"):
        return asdict(value)
    return value
