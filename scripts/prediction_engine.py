"""Transparent baseline race ranking used for independent Gemini review.

This is an experimental dry-run engine, not the production PWA predictor.
It ranks boats from observed race data only; missing values are omitted rather
than guessed. It creates no odds, probabilities, combinations, or bet advice.
"""
from __future__ import annotations

from typing import Any

FEATURES = (
    ("national_win_rate", 0.20, True),
    ("local_win_rate", 0.15, True),
    ("motor_top_2_percent", 0.15, True),
    ("national_top_2_percent", 0.10, True),
    ("average_start_timing", 0.15, False),
    ("start_timing", 0.10, False),
    ("exhibition_time", 0.15, False),
)


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if result == result and abs(result) != float("inf") else None


def _percentile_scores(values: dict[str, float], higher_is_better: bool) -> dict[str, float]:
    if not values:
        return {}
    ordered = sorted(values.items(), key=lambda item: item[1], reverse=higher_is_better)
    if len(ordered) == 1:
        return {ordered[0][0]: 50.0}
    # Average tied positions, mapped to 0..100.
    out: dict[str, float] = {}
    i = 0
    while i < len(ordered):
        j = i
        while j + 1 < len(ordered) and ordered[j + 1][1] == ordered[i][1]:
            j += 1
        rank_mid = (i + j) / 2
        score = 100.0 * (len(ordered) - 1 - rank_mid) / (len(ordered) - 1)
        if not higher_is_better:
            score = 100.0 - score
        for k in range(i, j + 1):
            out[ordered[k][0]] = score
        i = j + 1
    return out


def build_prediction(race: dict[str, Any]) -> dict[str, Any]:
    entries = race.get("entries") if isinstance(race.get("entries"), dict) else {}
    preview = race.get("preview") if isinstance(race.get("preview"), dict) else {}
    preview_racers = preview.get("racers") if isinstance(preview.get("racers"), dict) else {}

    rows: dict[str, dict[str, Any]] = {}
    for entry_key, entry in entries.items():
        if not isinstance(entry, dict):
            continue
        lane = str(entry.get("entry_number", entry_key))
        preview_row = preview_racers.get(lane, {})
        if not isinstance(preview_row, dict):
            preview_row = {}
        course = _number(preview_row.get("course_number"))
        rows[lane] = {
            "lane": int(lane) if lane.isdigit() else lane,
            "name": entry.get("name"),
            "course": int(course) if course is not None else None,
            "rank": entry.get("rank_number_source"),
            "features": {
                "national_win_rate": _number(entry.get("national_win_rate")),
                "local_win_rate": _number(entry.get("local_win_rate")),
                "motor_top_2_percent": _number(entry.get("motor_top_2_percent")),
                "national_top_2_percent": _number(entry.get("national_top_2_percent")),
                "average_start_timing": _number(entry.get("average_start_timing")),
                "start_timing": _number(preview_row.get("start_timing")),
                "exhibition_time": _number(preview_row.get("exhibition_time")),
            },
        }

    feature_scores: dict[str, dict[str, float]] = {}
    for feature, _weight, higher_is_better in FEATURES:
        values = {
            lane: row["features"][feature]
            for lane, row in rows.items()
            if row["features"][feature] is not None
        }
        feature_scores[feature] = _percentile_scores(values, higher_is_better)

    rankings = []
    for lane, row in rows.items():
        weighted = 0.0
        weight_total = 0.0
        used = []
        for feature, weight, _higher in FEATURES:
            score = feature_scores[feature].get(lane)
            if score is not None:
                weighted += score * weight
                weight_total += weight
                used.append(feature)
        score = round(weighted / weight_total, 1) if weight_total else None
        rankings.append({
            "lane": row["lane"],
            "name": row["name"],
            "course": row["course"],
            "score": score,
            "data_coverage": len(used),
            "used_features": used,
        })
    rankings.sort(key=lambda item: (item["score"] is not None, item["score"] or -1), reverse=True)

    course_one = next((r for r in rankings if r["course"] == 1), None)
    challengers = [r for r in rankings if r["course"] not in (None, 1) and r["score"] is not None]
    inside_risk_signals = []
    if course_one and course_one["score"] is not None:
        if challengers and max(r["score"] for r in challengers) >= course_one["score"] + 10:
            strongest = max(challengers, key=lambda r: r["score"])
            inside_risk_signals.append({
                "type": "challenger_score_gap",
                "detail": f"進入{strongest['course']}コース（枠{strongest['lane']}）の総合相対スコアが1コース艇を10点以上上回る",
            })
        inside_features = rows.get(str(course_one["lane"]), {}).get("features", {})
        for feature, threshold, label in (
            ("start_timing", 0.05, "展示スタート"),
            ("exhibition_time", 0.08, "展示タイム"),
        ):
            inside_value = inside_features.get(feature)
            rival_values = [
                rows[str(r["lane"])]["features"].get(feature)
                for r in challengers if str(r["lane"]) in rows
            ]
            rival_values = [v for v in rival_values if v is not None]
            if inside_value is not None and rival_values and inside_value - min(rival_values) >= threshold:
                inside_risk_signals.append({
                    "type": feature,
                    "detail": f"1コース艇の{label}が最速艇より{inside_value - min(rival_values):.2f}遅い",
                })

    if course_one is None:
        inside_risk = "判定保留（実進入コース不明）"
    elif len(inside_risk_signals) >= 2:
        inside_risk = "高め"
    elif len(inside_risk_signals) == 1:
        inside_risk = "注意"
    else:
        inside_risk = "現データでは強い崩れ根拠なし"

    return {
        "engine": "experimental_relative_rank_v1",
        "race_id": race.get("race_id"),
        "ranking": rankings,
        "inside_risk": inside_risk,
        "inside_risk_evidence": inside_risk_signals,
        "course_mapping": [
            {"lane": row["lane"], "actual_course": row["course"]}
            for row in rows.values()
        ],
        "weather": {
            "wind_speed": _number(preview.get("wind_speed")),
            "wind_direction": preview.get("wind_direction_number_source"),
            "wave_height": _number(preview.get("wave_height")),
        },
        "limitations": [
            "相対順位の実験版であり、的中確率ではない",
            "展示・進入など欠損項目は補完せず、使える項目だけで比較",
            "オッズ・買い目・期待値は生成しない",
        ],
    }
