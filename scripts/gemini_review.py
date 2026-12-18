"""Independent Gemini review for BOAT AI race predictions.

This module is server-side only. It never writes production data and never
creates odds, probabilities, or betting candidates. The caller must provide
the BOAT AI prediction separately; missing source fields stay missing.
"""
from __future__ import annotations

import json
import os
import socket
import time
import urllib.error
import urllib.request
from typing import Any

API_ROOT = "https://generativelanguage.googleapis.com/v1beta/models"
DEFAULT_MODEL = "gemini-3.8-flash"
TIMEOUT_SECONDS = 20
MAX_ATTEMPTS = 2
RETRYABLE_HTTP_STATUS = {429, 500, 502, 503, 504}

RACE_FIELDS = (
    "race_id", "date_jst", "stadium_code", "race_no", "entries", "preview"
)


def _json_safe(value: Any, depth: int = 0) -> Any:
    """Bound and sanitize source data before sending it to an external model."""
    if depth > 5:
        return None
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return value[:500]
    if isinstance(value, dict):
        return {
            str(key)[:80]: _json_safe(item, depth + 1)
            for key, item in list(value.items())[:100]
        }
    if isinstance(value, (list, tuple)):
        return [_json_safe(item, depth + 1) for item in value[:100]]
    return str(value)[:200]


def build_review_prompt(race: dict[str, Any], boat_prediction: dict[str, Any]) -> str:
    """Build a factual, independent review request from already-fetched data."""
    race_data = {key: race.get(key) for key in RACE_FIELDS if key in race}
    payload = {
        "race_data": _json_safe(race_data),
        "boat_ai_prediction": _json_safe(boat_prediction),
    }
    return (
        "あなたはBOAT AIとは独立した競艇レース分析者です。"
        "与えられた実データだけを根拠に、BOAT AI予想を批判的に検証してください。"
        "欠損値を推測で補わず、展示・進入コース・スタート・選手力・モーター・"
        "風波の根拠を区別してください。枠番と実際の進入コースを混同しないでください。"
        "イン逃げを無条件に本命視せず、イン崩れの条件、まくり・差し・まくり差し、"
        "外枠の勝ち筋を検討してください。逆張りだけの穴狙いは禁止です。"
        "オッズは入力されていないため、期待値・購入判断・買い目を作らないでください。"
        "予測確率を捏造せず、確信度は low/medium/high の定性評価にしてください。"
        "出力は指定JSONのみ。evidenceとmissing_dataを必ず明示してください。\n\n"
        + json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    )


def review_race(
    race: dict[str, Any],
    boat_prediction: dict[str, Any],
    api_key: str | None = None,
    model: str | None = None,
) -> dict[str, Any]:
    """Call Gemini with one bounded retry for transient service/network errors."""
    key = api_key or os.getenv("GEMINI_API_KEY")
    if not key:
        return {"status": "skipped", "reason": "GEMINI_API_KEY is not configured"}

    model_id = model or os.getenv("GEMINI_MODEL") or DEFAULT_MODEL
    prompt = build_review_prompt(race, boat_prediction)
    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.2,
            "maxOutputTokens": 1800,
        },
    }
    request = urllib.request.Request(
        f"{API_ROOT}/{model_id}:generateContent",
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": key,
        },
        method="POST",
    )

    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                result = json.loads(response.read().decode("utf-8"))
            parts = result.get("candidates", [{}])[0].get("content", {}).get("parts", [])
            response_text = "\n".join(
                part.get("text", "") for part in parts if isinstance(part, dict)
            )
            if not response_text:
                return {"status": "error", "reason": "Gemini returned no text", "attempts": attempt}
            try:
                review = json.loads(response_text)
            except json.JSONDecodeError:
                return {
                    "status": "error",
                    "reason": "Gemini response was not valid JSON",
                    "raw_text": response_text[:4000],
                    "attempts": attempt,
                }
            return {
                "status": "ok",
                "model": model_id,
                "attempts": attempt,
                "review": review,
            }
        except urllib.error.HTTPError as exc:
            if exc.code in RETRYABLE_HTTP_STATUS and attempt < MAX_ATTEMPTS:
                time.sleep(min(2 ** (attempt - 1), 2))
                continue
            return {
                "status": "error",
                "reason": f"Gemini HTTP {exc.code}",
                "attempts": attempt,
            }
        except (TimeoutError, socket.timeout, urllib.error.URLError) as exc:
            if attempt < MAX_ATTEMPTS:
                time.sleep(min(2 ** (attempt - 1), 2))
                continue
            return {
                "status": "error",
                "reason": f"Gemini request failed: {type(exc).__name__}",
                "attempts": attempt,
            }
        except Exception as exc:
            return {
                "status": "error",
                "reason": f"Gemini request failed: {type(exc).__name__}",
                "attempts": attempt,
            }

    return {"status": "error", "reason": "Gemini request exhausted retries"}
