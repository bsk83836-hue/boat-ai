import test from "node:test";
import assert from "node:assert/strict";
import worker, { buildFactIndex, sanitizeRequest, validateReview } from "../cloudflare/worker.mjs";

const race = {
  race_id: "20261218-03-01",
  entries: {
    "1": { entry_number: 1, name: "選手A", rank_number_source: "A1", national_win_rate: 6.36, flying_count_source: "F0" },
    "5": { entry_number: 5, name: "選手B", local_win_rate: 6.86 }
  },
  preview: { wind_speed_source: "3m", racers: {
    "1": { course_number: 1, start_timing_source: ".13", exhibition_time_source: "6.68" },
    "5": { course_number: 5, start_timing_source: "F.19", exhibition_time_source: "6.54" }
  } }
};
const prediction = { engine: "experimental_relative_rank_v1", inside_risk: "high", ranking: [] };

function validReview() {
  return {
    agreement: "partial", race_shape: "イン崩れ警戒", independent_tickets: [{ first: "5", second: "1", third: "2", rationale: "5コースの展示タイム6.54を根拠に検討", fact_ids: ["L5.actual_course", "L5.exhibition_time"] }], inside_risk: "high",
    top_threats: [{ analysis: "選手Aの全国勝率は6.4", fact_ids: ["L1.name", "L1.national_win_rate"] }],
    winning_paths: [{ path: "5コースからの攻め", condition: "展示タイム6.54を根拠に検討", fact_ids: ["L5.actual_course", "L5.exhibition_time"] }],
    evidence: [{ statement: "1号艇の展示STは.13", fact_ids: ["L1.exhibition_start"] }],
    missing_data: ["モーター節間評価"], confidence: "medium", critique: "追加確認が必要"
  };
}

test("sanitizeRequest strips odds and non-allowlisted fields", () => {
  const result = sanitizeRequest({ race: { ...race, odds: { trifecta: "1-2-3" } }, prediction: { ...prediction, picks: ["1-2-3"] } });
  assert.equal(result.race.odds, undefined);
  assert.equal(result.prediction.picks, undefined);
  assert.equal(Object.keys(result.race.entries).length, 2);
});

test("fact index preserves source values and actual course", () => {
  const facts = buildFactIndex(race);
  assert.equal(facts["L1.exhibition_start"].value, ".13");
  assert.equal(facts["L5.exhibition_start"].value, "F.19");
  assert.equal(facts["L5.actual_course"].value, 5);
  assert.equal(facts["L1.national_win_rate"].value, 6.36);
});

test("validates known fact IDs and one-decimal rounding", () => {
  const facts = buildFactIndex(race);
  assert.equal(validateReview(validReview(), facts), null);
});

test("accepts independent trifecta candidates with distinct lanes and grounded facts", () => {
  const facts = buildFactIndex(race);
  assert.equal(validateReview(validReview(), facts), null);
});

test("rejects duplicate lanes or unsupported independent ticket claims", () => {
  const facts = buildFactIndex(race);
  const review = validReview();
  review.independent_tickets[0].third = "5";
  assert.match(validateReview(review, facts), /Invalid trifecta ticket/);
});

test("rejects unknown fact IDs", () => {
  const facts = buildFactIndex(race);
  const review = validReview();
  review.evidence[0].fact_ids = ["L1.not_a_real_fact"];
  assert.match(validateReview(review, facts), /fact_ids/);
});

test("rejects numeric claims not supported by cited facts", () => {
  const facts = buildFactIndex(race);
  const review = validReview();
  review.top_threats[0].analysis = "選手Aの全国勝率は7.9";
  assert.match(validateReview(review, facts), /Unsupported numeric claim/);
});

test("rejects review missing required factual sections", () => {
  const facts = buildFactIndex(race);
  const review = validReview();
  delete review.evidence;
  assert.match(validateReview(review, facts), /Invalid review section/);
});


test("health route is status-only and origin-restricted", async () => {
  const response = await worker.fetch(new Request("https://worker.example/health", {
    headers: { Origin: "https://bsk83836-hue.github.io" }
  }), { ALLOWED_ORIGINS: "https://bsk83836-hue.github.io,https://feat-dry-run-pipeline.boat-ai-preview.pages.dev" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok", service: "boat-ai-gemini-review" });
});

test("allows the exact preview origin", async () => {
  const response = await worker.fetch(new Request("https://worker.example/health", {
    headers: { Origin: "https://feat-dry-run-pipeline.boat-ai-preview.pages.dev" }
  }), { ALLOWED_ORIGINS: "https://bsk83836-hue.github.io,https://feat-dry-run-pipeline.boat-ai-preview.pages.dev" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://feat-dry-run-pipeline.boat-ai-preview.pages.dev");
});

test("rejects an unapproved origin", async () => {
  const response = await worker.fetch(new Request("https://worker.example/health", {
    headers: { Origin: "https://evil.example" }
  }), { ALLOWED_ORIGINS: "https://bsk83836-hue.github.io,https://feat-dry-run-pipeline.boat-ai-preview.pages.dev" });
  assert.equal(response.status, 403);
});

test("preflight allows only the configured PWA origin", async () => {
  const response = await worker.fetch(new Request("https://worker.example/review", {
    method: "OPTIONS", headers: { Origin: "https://bsk83836-hue.github.io" }
  }), { ALLOWED_ORIGIN: "https://bsk83836-hue.github.io" });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://bsk83836-hue.github.io");
});

test("review endpoint fails closed when secrets or rate limiter are missing", async () => {
  const response = await worker.fetch(new Request("https://worker.example/review", {
    method: "POST",
    headers: { Origin: "https://bsk83836-hue.github.io", "Content-Type": "application/json" },
    body: JSON.stringify({ race, prediction, turnstileToken: "test" })
  }), { ALLOWED_ORIGIN: "https://bsk83836-hue.github.io" });
  assert.equal(response.status, 503);
});
