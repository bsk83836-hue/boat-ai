"""Independent, fact-traceable Gemini review for BOAT AI race predictions."""
from __future__ import annotations

import json
import os
import re
from decimal import Decimal, InvalidOperation
import socket
import time
import urllib.error
import urllib.request
from typing import Any

API_ROOT = "https://generativelanguage.googleapis.com/v1beta/models"
DEFAULT_MODEL = "gemini-3.5-flash-lite"
TIMEOUT_SECONDS = 20
MAX_ATTEMPTS = 3
RETRYABLE_HTTP_STATUS = {429, 500, 502, 503, 504}
RACE_FIELDS = ("race_id", "date_jst", "stadium_code", "race_no", "entries", "preview")

REVIEW_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "agreement": {"type": "STRING", "enum": ["agree", "partial", "disagree"]},
        "race_shape": {"type": "STRING"},
        "inside_risk": {"type": "STRING", "enum": ["low", "medium", "high", "unknown"]},
        "top_threats": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "analysis": {"type": "STRING"},
                    "fact_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
                "required": ["analysis", "fact_ids"],
            },
        },
        "winning_paths": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "path": {"type": "STRING"},
                    "condition": {"type": "STRING"},
                    "fact_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
                "required": ["path", "condition", "fact_ids"],
            },
        },
        "evidence": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "statement": {"type": "STRING"},
                    "fact_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
                "required": ["statement", "fact_ids"],
            },
        },
        "missing_data": {"type": "ARRAY", "items": {"type": "STRING"}},
        "confidence": {"type": "STRING", "enum": ["low", "medium", "high"]},
        "critique": {"type": "STRING"},
    },
    "required": [
        "agreement", "race_shape", "inside_risk", "top_threats",
        "winning_paths", "evidence", "missing_data", "confidence", "critique"
    ],
}


def _json_safe(value: Any, depth: int = 0) -> Any:
    if depth > 5:
        return None
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return value[:500]
    if isinstance(value, dict):
        return {str(k)[:80]: _json_safe(v, depth + 1) for k, v in list(value.items())[:100]}
    if isinstance(value, (list, tuple)):
        return [_json_safe(v, depth + 1) for v in value[:100]]
    return str(value)[:200]


def build_fact_index(race: dict[str, Any]) -> dict[str, Any]:
    """Create stable IDs for factual source values; no values are inferred."""
    entries = race.get("entries") if isinstance(race.get("entries"), dict) else {}
    preview = race.get("preview") if isinstance(race.get("preview"), dict) else {}
    preview_racers = preview.get("racers") if isinstance(preview.get("racers"), dict) else {}
    facts: dict[str, Any] = {}

    def add(fact_id: str, value: Any, source: str) -> None:
        if value is not None and value != "":
            facts[fact_id] = {"value": _json_safe(value), "source": source}

    for lane_key, entry in entries.items():
        if not isinstance(entry, dict):
            continue
        lane = str(entry.get("entry_number", lane_key))
        pr = preview_racers.get(lane, {})
        if not isinstance(pr, dict):
            pr = {}
        fields = (
            ("name", entry.get("name"), "entries"),
            ("rank", entry.get("rank_number_source"), "entries"),
            ("national_win_rate", entry.get("national_win_rate"), "entries"),
            ("national_top_2_percent", entry.get("national_top_2_percent"), "entries"),
            ("local_win_rate", entry.get("local_win_rate"), "entries"),
            ("motor_top_2_percent", entry.get("motor_top_2_percent"), "entries"),
            ("average_start_timing", entry.get("average_start_timing"), "entries"),
            ("flying_count", entry.get("flying_count_source", entry.get("flying_count")), "entries"),
            ("late_count", entry.get("late_count_source", entry.get("late_count")), "entries"),
            ("actual_course", pr.get("course_number"), "preview"),
            ("exhibition_start", pr.get("start_timing_source", pr.get("start_timing")), "preview"),
            ("exhibition_time", pr.get("exhibition_time_source", pr.get("exhibition_time")), "preview"),
        )
        for field, value, source in fields:
            add(f"L{lane}.{field}", value, source)

    for field, value in (
        ("wind_speed", preview.get("wind_speed_source", preview.get("wind_speed"))),
        ("wind_direction", preview.get("wind_direction_number_source")),
        ("wave_height", preview.get("wave_height_source", preview.get("wave_height"))),
    ):
        add(f"weather.{field}", value, "preview")
    return facts


def build_review_prompt(race: dict[str, Any], boat_prediction: dict[str, Any]) -> str:
    race_data = {key: race.get(key) for key in RACE_FIELDS if key in race}
    facts = build_fact_index(race)
    payload = {
        "race_data": _json_safe(race_data),
        "verified_fact_index": facts,
        "boat_ai_prediction": _json_safe(boat_prediction),
    }
    return (
        "あなたはBOAT AIとは独立した競艇レース分析者です。"
        "入力された実データだけを根拠に予想を批判的に検証してください。"
        "枠番と実進入コースを混同せず、イン逃げを無条件に本命視しないでください。"
        "イン崩れ、まくり、差し、まくり差し、外枠の勝ち筋を成立条件付きで検討してください。"
        "verified_fact_indexは参照可能な事実の唯一の許可リストです。"
        "top_threats、winning_paths、evidenceの各項目には、主張を支えるfact_idsを必ず付けてください。"
        "fact_idsには許可リストに存在するIDだけを使い、値を推測・補完しないでください。"
        "文章内の小数値は、同じ項目のfact_idsが示すsource値と完全に一致させてください。"
        "選手名はsourceの表記をそのまま使い、似た名前に置き換えないでください。"
        "根拠がない主張は記載せず、確認できない情報はmissing_dataに記載してください。"
        "展示STのF表記はsource値をそのまま尊重し、正負の数値だけからF判定しないでください。"
        "オッズ・期待値・購入判断・買い目は作らず、確率を捏造しないでください。"
        "BOAT AIの予想をそのまま追認せず、必ず独立して評価してください。"
        "最初にBOAT AIの予想をいったん脇に置き、各艇の事実データから自分の展開仮説を組み立ててください。"
        "critiqueには、BOAT AIが見落としている可能性が最も高い弱点を具体的に書いてください。"
        "agreementがagreeの場合でも、BOAT AIの本線が崩れる現実的な反対シナリオを最低1つ検討し、根拠が足りなければその不足を明記してください。"
        "イン逃げ以外の決着を機械的に増やすのではなく、外枠や差し・まくりが成立する事実上の条件がある場合だけ有力視してください。"
        "根拠のある反対意見がない場合は無理に異論を作らず、独立分析でも同じ結論になる理由と、結論を変える追加情報をcritiqueに記載してください。"
        "confidenceはlow/medium/highの定性評価としてください。"
        "JSON Schemaで指定された9つのキーをすべて出力してください。\n\n"
        + json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    )


def _decimal_tokens(value: Any) -> set[str]:
    """Extract decimal values for deterministic cross-checking against cited facts."""
    normalized = set()
    for token in re.findall(r"(?<![A-Za-z])(?:\d+\.\d+|\.\d+)", str(value)):
        try:
            normalized.add(format(Decimal(token).normalize(), "f"))
        except InvalidOperation:
            continue
    return normalized


def _validate_claim_numbers(
    row: dict[str, Any], facts: dict[str, Any], section: str, index: int
) -> tuple[bool, str]:
    source_numbers: set[str] = set()
    for fact_id in row.get("fact_ids", []):
        fact = facts.get(fact_id)
        if fact is not None:
            source_numbers.update(_decimal_tokens(fact.get("value")))
    statement = " ".join(
        str(row.get(key, "")) for key in ("analysis", "path", "condition", "statement")
    )
    # Gemini may round a cited source value to one decimal place in prose.
    # Accept exact source decimals or conventional one-decimal rounding only.
    rounded_source_numbers = set(source_numbers)
    for token in source_numbers:
        try:
            rounded_source_numbers.add(format(Decimal(token).quantize(Decimal("0.1")), "f"))
        except InvalidOperation:
            continue
    unsupported = sorted(_decimal_tokens(statement) - rounded_source_numbers)
    if unsupported:
        return False, (
            f"Gemini {section}[{index}] has numeric claims absent from cited facts: "
            + ", ".join(unsupported)
        )
    return True, ""


def _validate_review(review: Any, allowed_fact_ids: set[str] | None = None, facts: dict[str, Any] | None = None) -> tuple[bool, str]:
    if not isinstance(review, dict):
        return False, "Gemini review must be a JSON object"
    missing = [key for key in REVIEW_SCHEMA["required"] if key not in review]
    if missing:
        return False, "Gemini review missing fields: " + ", ".join(missing)
    for key in ("race_shape", "critique"):
        if not isinstance(review.get(key), str):
            return False, f"Gemini review field {key} must be a string"
    if not isinstance(review.get("missing_data"), list) or not all(isinstance(x, str) for x in review["missing_data"]):
        return False, "Gemini review field missing_data must be a string array"
    enums = {
        "agreement": {"agree", "partial", "disagree"},
        "inside_risk": {"low", "medium", "high", "unknown"},
        "confidence": {"low", "medium", "high"},
    }
    for key, allowed in enums.items():
        if review.get(key) not in allowed:
            return False, f"Gemini review field {key} has an unsupported value"

    for section, text_fields in (
        ("top_threats", ("analysis",)),
        ("winning_paths", ("path", "condition")),
        ("evidence", ("statement",)),
    ):
        rows = review.get(section)
        if not isinstance(rows, list):
            return False, f"Gemini review field {section} must be an array"
        for index, row in enumerate(rows):
            if not isinstance(row, dict):
                return False, f"Gemini review {section}[{index}] must be an object"
            for field in text_fields:
                if not isinstance(row.get(field), str):
                    return False, f"Gemini review {section}[{index}].{field} must be a string"
            refs = row.get("fact_ids")
            if not isinstance(refs, list) or not refs or not all(isinstance(x, str) for x in refs):
                return False, f"Gemini review {section}[{index}] needs fact_ids"
            if allowed_fact_ids is not None:
                unknown = sorted(set(refs) - allowed_fact_ids)
                if unknown:
                    return False, "Gemini review references unknown fact_ids: " + ", ".join(unknown)
            if facts is not None:
                valid_numbers, reason = _validate_claim_numbers(row, facts, section, index)
                if not valid_numbers:
                    return False, reason
    return True, ""


def review_race(
    race: dict[str, Any],
    boat_prediction: dict[str, Any],
    api_key: str | None = None,
    model: str | None = None,
) -> dict[str, Any]:
    key = api_key or os.getenv("GEMINI_API_KEY")
    if not key:
        return {"status": "skipped", "reason": "GEMINI_API_KEY is not configured"}

    model_id = model or os.getenv("GEMINI_MODEL") or DEFAULT_MODEL
    prompt = build_review_prompt(race, boat_prediction)
    facts = build_fact_index(race)
    allowed_fact_ids = set(facts)
    last_validation_error = ""

    for attempt in range(1, MAX_ATTEMPTS + 1):
        attempt_prompt = prompt
        if last_validation_error:
            attempt_prompt += (
                "\n\\n前回の回答は検証で却下されました。必ず修正して再回答してください。"
                "\n却下理由: " + last_validation_error
                + "\nfact_idsはverified_fact_indexに存在するIDを完全一致でコピーしてください。"
                "存在しないIDや空白入りIDを作らないでください。"
                "数値を含む文は、その数値を実際に含むfact_idだけを引用してください。"
                "根拠が不足する場合はその文を削除し、missing_dataに記載してください。"
            )
        body = {
            "contents": [{"role": "user", "parts": [{"text": attempt_prompt}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseJsonSchema": REVIEW_SCHEMA,
                "temperature": 0.2,
                "maxOutputTokens": 1800,
            },
        }
        request = urllib.request.Request(
            f"{API_ROOT}/{model_id}:generateContent",
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-goog-api-key": key},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                result = json.loads(response.read().decode("utf-8"))
            parts = result.get("candidates", [{}])[0].get("content", {}).get("parts", [])
            response_text = "\n".join(part.get("text", "") for part in parts if isinstance(part, dict))
            if not response_text:
                return {"status": "error", "reason": "Gemini returned no text", "attempts": attempt}
            try:
                review = json.loads(response_text)
            except json.JSONDecodeError:
                return {"status": "error", "reason": "Gemini response was not valid JSON", "attempts": attempt}
            valid, reason = _validate_review(review, allowed_fact_ids, facts)
            if not valid:
                last_validation_error = reason
                if attempt < MAX_ATTEMPTS:
                    time.sleep(min(2 ** (attempt - 1), 4))
                    continue
                return {"status": "error", "reason": reason, "attempts": attempt}
            return {
                "status": "ok",
                "model": model_id,
                "attempts": attempt,
                "verified_fact_id_count": len(allowed_fact_ids),
                "review": review,
            }
        except urllib.error.HTTPError as exc:
            if exc.code in RETRYABLE_HTTP_STATUS and attempt < MAX_ATTEMPTS:
                time.sleep(min(2 ** (attempt - 1), 4))
                continue
            return {"status": "error", "reason": f"Gemini HTTP {exc.code}", "attempts": attempt}
        except (TimeoutError, socket.timeout, urllib.error.URLError) as exc:
            if attempt < MAX_ATTEMPTS:
                time.sleep(min(2 ** (attempt - 1), 4))
                continue
            return {"status": "error", "reason": f"Gemini request failed: {type(exc).__name__}", "attempts": attempt}
        except Exception as exc:
            return {"status": "error", "reason": f"Gemini request failed: {type(exc).__name__}", "attempts": attempt}
    return {"status": "error", "reason": "Gemini request exhausted retries"}
