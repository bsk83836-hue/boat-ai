"""Read-only validation runner. Does not write data/analysis.json or history."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from datetime import datetime, timezone
from fetchers import load_and_match_races, to_dict


def check_ai_secret_presence() -> dict:
    return {
        "openai_key_present": bool(os.getenv("OPENAI_API_KEY")),
        "gemini_key_present": bool(os.getenv("GEMINI_API_KEY")),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true", required=True)
    parser.add_argument("--date", default="")
    args = parser.parse_args()

    date = args.date.strip() or None
    bundles, fetches = load_and_match_races(date)
    errors = []
    if not any(x.ok and x.source == "entries" for x in fetches):
        errors.append("出走表フィードを取得できません")
    if not bundles:
        errors.append("出走表からレースを1件も抽出できません")

    report = {
        "mode": "dry-run",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "production_files_written": False,
        "history_written": False,
        "ai_secrets": check_ai_secret_presence(),
        "fetches": [
            {
                "source": x.source, "url": x.url, "fetched_at": x.fetched_at,
                "ok": x.ok, "status_code": x.status_code, "error": x.error,
                "record_count": (
                    len(x.data.get("previews", [])) if x.source == "preview" and isinstance(x.data, dict)
                    else len(x.data) if isinstance(x.data, list)
                    else len(x.data.get("odds", [])) if x.source == "odds" and isinstance(x.data, dict) and isinstance(x.data.get("odds"), list)
                    else None
                )
            } for x in fetches
        ],
        "race_count": len(bundles),
        "matched_preview_count": sum(x.preview is not None for x in bundles),
        "matched_odds_count": sum(x.trifecta_odds is not None for x in bundles),
        "races_sample": [to_dict(x) for x in bundles[:5]],
        "validation_pending": True,
        "bet_candidates_created": 0,
        "errors": errors,
        "valid": not errors,
        "notes": [
            "This stage validates feed access and race-key matching only.",
            "No probabilities, EV, or betting candidates are generated.",
            "OpenAI/Gemini generation and independent review are not yet implemented.",
            "No production JSON or history file is modified."
        ]
    }
    out = Path("artifacts/dry-run-report.json")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: report[k] for k in (
        "mode", "race_count", "matched_preview_count", "matched_odds_count",
        "validation_pending", "bet_candidates_created", "valid", "errors"
    )}, ensure_ascii=False))
    return 0 if report["valid"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
