# BOAT AI batch analysis feed

The front end reads `data/analysis.json`. Generate/update this file in a trusted batch job; do not call Gemini from the browser.

## JSON contract

```json
{
  "generated_at": "2026-12-18T08:00:00+09:00",
  "summary": {
    "races": 1,
    "hit_rate": 20.0,
    "return_rate": 108.5,
    "net_profit": 850
  },
  "races": [
    {
      "venue": "大村",
      "race_no": "12R",
      "deadline": "20:45",
      "confidence": 72,
      "volatility": "高",
      "gemini_comment": "レース固有の短評",
      "picks": [
        { "combo": "4-1-2", "prob": 0.08, "odds": 18.4, "ev": 1.472, "stake": 200 }
      ]
    }
  ]
}
```

- `prob` is a calibrated probability from 0 to 1, not the app's confidence score.
- `odds` is decimal odds including the returned stake.
- `ev` is gross expected return multiple: `prob * odds`. The UI recalculates it if omitted.
- `stake` is optional source metadata; the UI calculates its own suggested stake from the selected budget.
- `summary.hit_rate` and `summary.return_rate` are percentages; `net_profit` is yen.
- Only include Gemini comments produced by the batch process from available race evidence.
- If the reciprocal-odds sum across the selected tickets is at least 1, no stake allocation can guarantee a non-negative result for every single-hit outcome. The UI blocks that allocation rather than pretending to prevent a loss.
