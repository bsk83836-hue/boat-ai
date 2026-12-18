// Exact origin allowlist supports the isolated Pages preview and the existing production PWA.
const GEMINI_SCHEMA = {
  type: "OBJECT",
  properties: {
    agreement: { type: "STRING", enum: ["agree", "partial", "disagree"] },
    race_shape: { type: "STRING" },
    inside_risk: { type: "STRING", enum: ["low", "medium", "high", "unknown"] },
    top_threats: { type: "ARRAY", items: { type: "OBJECT", properties: {
      analysis: { type: "STRING" }, fact_ids: { type: "ARRAY", items: { type: "STRING" } }
    }, required: ["analysis", "fact_ids"] } },
    winning_paths: { type: "ARRAY", items: { type: "OBJECT", properties: {
      path: { type: "STRING" }, condition: { type: "STRING" }, fact_ids: { type: "ARRAY", items: { type: "STRING" } }
    }, required: ["path", "condition", "fact_ids"] } },
    evidence: { type: "ARRAY", items: { type: "OBJECT", properties: {
      statement: { type: "STRING" }, fact_ids: { type: "ARRAY", items: { type: "STRING" } }
    }, required: ["statement", "fact_ids"] } },
    missing_data: { type: "ARRAY", items: { type: "STRING" } },
    confidence: { type: "STRING", enum: ["low", "medium", "high"] },
    critique: { type: "STRING" }
  },
  required: ["agreement", "race_shape", "inside_risk", "top_threats", "winning_paths", "evidence", "missing_data", "confidence", "critique"]
};

const ENTRY_FIELDS = [
  "entry_number", "name", "rank_number_source", "national_win_rate",
  "national_top_2_percent", "local_win_rate", "motor_top_2_percent",
  "average_start_timing", "flying_count_source", "flying_count",
  "late_count_source", "late_count"
];
const PREVIEW_FIELDS = [
  "wind_speed_source", "wind_speed", "wind_direction_number_source",
  "wave_height_source", "wave_height"
];
const RACER_FIELDS = [
  "course_number", "start_timing_source", "start_timing",
  "exhibition_time_source", "exhibition_time"
];
const PREDICTION_FIELDS = [
  "engine", "race_id", "ranking", "inside_risk", "inside_risk_evidence",
  "course_mapping", "weather", "limitations"
];

function pick(source, fields) {
  const out = {};
  if (!source || typeof source !== "object" || Array.isArray(source)) return out;
  for (const field of fields) {
    const value = source[field];
    if (value !== undefined && value !== null && value !== "") out[field] = value;
  }
  return out;
}

export function sanitizeRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid request");
  const sourceRace = body.race;
  const sourcePrediction = body.prediction;
  if (!sourceRace || typeof sourceRace !== "object" || !sourcePrediction || typeof sourcePrediction !== "object") {
    throw new Error("race and prediction are required");
  }
  const entries = {};
  for (const lane of ["1", "2", "3", "4", "5", "6"]) {
    const entry = sourceRace.entries?.[lane];
    if (entry && typeof entry === "object") entries[lane] = pick(entry, ENTRY_FIELDS);
  }
  const sourcePreview = sourceRace.preview && typeof sourceRace.preview === "object" ? sourceRace.preview : {};
  const racers = {};
  for (const lane of ["1", "2", "3", "4", "5", "6"]) {
    const racer = sourcePreview.racers?.[lane];
    if (racer && typeof racer === "object") racers[lane] = pick(racer, RACER_FIELDS);
  }
  const race = {
    ...pick(sourceRace, ["race_id", "date_jst", "stadium_code", "race_no"]),
    entries,
    preview: { ...pick(sourcePreview, PREVIEW_FIELDS), racers }
  };
  const prediction = pick(sourcePrediction, PREDICTION_FIELDS);
  if (Object.keys(entries).length < 2) throw new Error("At least two entry rows are required");
  return { race, prediction };
}

export function buildFactIndex(race) {
  const facts = {};
  const add = (id, value, source) => {
    if (value !== undefined && value !== null && value !== "") facts[id] = { value, source };
  };
  for (const lane of ["1", "2", "3", "4", "5", "6"]) {
    const entry = race.entries?.[lane] || {};
    const preview = race.preview?.racers?.[lane] || {};
    const fields = [
      ["name", entry.name, "entries"],
      ["rank", entry.rank_number_source, "entries"],
      ["national_win_rate", entry.national_win_rate, "entries"],
      ["national_top_2_percent", entry.national_top_2_percent, "entries"],
      ["local_win_rate", entry.local_win_rate, "entries"],
      ["motor_top_2_percent", entry.motor_top_2_percent, "entries"],
      ["average_start_timing", entry.average_start_timing, "entries"],
      ["flying_count", entry.flying_count_source ?? entry.flying_count, "entries"],
      ["late_count", entry.late_count_source ?? entry.late_count, "entries"],
      ["actual_course", preview.course_number, "preview"],
      ["exhibition_start", preview.start_timing_source ?? preview.start_timing, "preview"],
      ["exhibition_time", preview.exhibition_time_source ?? preview.exhibition_time, "preview"]
    ];
    for (const [field, value, source] of fields) add("L" + lane + "." + field, value, source);
  }
  const preview = race.preview || {};
  add("weather.wind_speed", preview.wind_speed_source ?? preview.wind_speed, "preview");
  add("weather.wind_direction", preview.wind_direction_number_source, "preview");
  add("weather.wave_height", preview.wave_height_source ?? preview.wave_height, "preview");
  return facts;
}

function decimalTokens(value) {
  const matches = String(value).match(/(?<![A-Za-z])(?:\d+\.\d+|\.\d+)/g) || [];
  return new Set(matches.map(token => {
    const number = Number(token);
    return Number.isFinite(number) ? number.toFixed(2).replace(/0+$/, "").replace(/\.$/, "") : token;
  }));
}

function sourceNumericTokens(value) {
  const exact = decimalTokens(value);
  const rounded = new Set(exact);
  for (const token of exact) {
    const number = Number(token);
    if (Number.isFinite(number)) rounded.add(number.toFixed(1));
  }
  return rounded;
}

export function validateReview(review, facts) {
  if (!review || typeof review !== "object" || Array.isArray(review)) return "Gemini review must be an object";
  const enums = {
    agreement: ["agree", "partial", "disagree"],
    inside_risk: ["low", "medium", "high", "unknown"],
    confidence: ["low", "medium", "high"]
  };
  for (const [key, values] of Object.entries(enums)) {
    if (!values.includes(review[key])) return "Invalid review field: " + key;
  }
  for (const key of ["race_shape", "critique"]) {
    if (typeof review[key] !== "string") return "Invalid review field: " + key;
  }
  if (!Array.isArray(review.missing_data) || !review.missing_data.every(x => typeof x === "string")) return "Invalid missing_data";
  const sections = [
    ["top_threats", ["analysis"]],
    ["winning_paths", ["path", "condition"]],
    ["evidence", ["statement"]]
  ];
  const allowedIds = new Set(Object.keys(facts));
  for (const [section, fields] of sections) {
    if (!Array.isArray(review[section])) return "Invalid review section: " + section;
    for (let index = 0; index < review[section].length; index++) {
      const row = review[section][index];
      if (!row || typeof row !== "object") return "Invalid " + section + " row";
      for (const field of fields) if (typeof row[field] !== "string") return "Invalid " + section + " text";
      if (!Array.isArray(row.fact_ids) || row.fact_ids.length === 0 || !row.fact_ids.every(id => typeof id === "string" && allowedIds.has(id))) {
        return "Missing or unknown fact_ids in " + section + "[" + index + "]";
      }
      const citedNumbers = new Set();
      for (const id of row.fact_ids) {
        for (const token of sourceNumericTokens(facts[id].value)) citedNumbers.add(token);
      }
      const statement = fields.map(field => row[field]).join(" ");
      for (const token of decimalTokens(statement)) {
        if (!citedNumbers.has(token)) return "Unsupported numeric claim in " + section + "[" + index + "]: " + token;
      }
    }
  }
  return null;
}

function jsonResponse(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": origin,
      "Vary": "Origin"
    }
  });
}

async function verifyTurnstile(token, request, expectedHost, env) {
  if (!token || typeof token !== "string" || token.length > 2048) return false;
  const form = new URLSearchParams();
  form.set("secret", env.TURNSTILE_SECRET_KEY);
  form.set("response", token);
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) form.set("remoteip", ip);
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) return false;
  const result = await response.json();
  return result.success === true &&
    result.hostname === expectedHost &&
    result.action === "boat_ai_review";
}

function buildPrompt(race, prediction, facts) {
  return [
    "あなたはBOAT AIとは独立した競艇レース分析者です。入力された実データだけを根拠に予想を批判的に検証してください。",
    "枠番と実進入コースを混同せず、イン逃げを無条件に本命視しないでください。まくり・差し・まくり差しと外枠の勝ち筋を成立条件付きで検討してください。",
    "verified_fact_indexは唯一の事実許可リストです。top_threats、winning_paths、evidenceには主張を支えるfact_idsを必ず付け、存在するIDだけを使ってください。",
    "小数値は引用したsource値と一致させるか、小数第1位に正しく丸めてください。選手名はsource表記を維持してください。根拠がない主張は記載せずmissing_dataへ。",
    "展示STのF表記を尊重し、負の数値だけからF判定しないでください。オッズ・期待値・購入判断・買い目・確率は生成しないでください。",
    JSON.stringify({ race, verified_fact_index: facts, boat_ai_prediction: prediction })
  ].join("\n\n");
}

async function handleReview(request, env, origin, expectedHost) {
  if (!env.GEMINI_API_KEY || !env.TURNSTILE_SECRET_KEY || !env.BOAT_AI_LIMITER) {
    return jsonResponse({ error: "Worker is not configured" }, 503, origin);
  }
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) return jsonResponse({ error: "Request could not be verified" }, 400, origin);
  const limit = await env.BOAT_AI_LIMITER.limit({ key: ip });
  if (!limit.success) return jsonResponse({ error: "Rate limit exceeded" }, 429, origin);

  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 24000) return jsonResponse({ error: "Request too large" }, 413, origin);
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 24000) return jsonResponse({ error: "Request too large" }, 413, origin);

  let body;
  try { body = JSON.parse(raw); } catch { return jsonResponse({ error: "Invalid JSON" }, 400, origin); }
  try {
    if (!(await verifyTurnstile(body.turnstileToken, request, expectedHost, env))) {
      return jsonResponse({ error: "Human verification failed" }, 403, origin);
    }
    const { race, prediction } = sanitizeRequest(body);
    const facts = buildFactIndex(race);
    const primaryModel = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
    const fallbackModel = env.GEMINI_FALLBACK_MODEL || "gemini-3.1-flash-lite";
    const models = [...new Set([primaryModel, fallbackModel].filter(Boolean))];
    const geminiBody = JSON.stringify({
      contents: [{ role: "user", parts: [{ text: buildPrompt(race, prediction, facts) }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseJsonSchema: GEMINI_SCHEMA,
        temperature: 0.2,
        maxOutputTokens: 1800
      }
    });
    let response;
    let model = primaryModel;
    let attempts = 0;
    const attemptedModels = [];
    // Two bounded attempts per model; use the fallback only for transient provider overload/outage.
    for (const candidateModel of models) {
      model = candidateModel;
      attemptedModels.push(candidateModel);
      const geminiUrl = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(candidateModel) + ":generateContent";
      for (let attempt = 0; attempt < 2; attempt++) {
        attempts++;
        response = await fetch(geminiUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
          body: geminiBody,
          signal: AbortSignal.timeout(20000)
        });
        if (response.ok || ![500, 502, 503, 504].includes(response.status) || attempt === 1) break;
        await new Promise(resolve => setTimeout(resolve, 800 * (attempt + 1)));
      }
      if (response.ok || ![500, 502, 503, 504].includes(response.status)) break;
    }
    if (!response.ok) {
      let providerStatus = "UNKNOWN";
      let providerMessage = "";
      try {
        const providerBody = await response.clone().json();
        providerStatus = String(providerBody?.error?.status || providerBody?.error?.code || "UNKNOWN").slice(0, 40);
        providerMessage = String(providerBody?.error?.message || "").replace(/[\\r\\n\\t]+/g, " ").slice(0, 240);
      } catch { /* Provider returned a non-JSON error body. */ }
      const diagnosticId = crypto.randomUUID();
      console.error(JSON.stringify({
        event: "gemini_provider_error",
        diagnosticId,
        httpStatus: response.status,
        providerStatus,
        providerMessage,
        model,
        attemptedModels,
        attempts
      }));
      return jsonResponse({
        error: "Gemini provider returned HTTP " + response.status,
        diagnostic: {
          id: diagnosticId,
          httpStatus: response.status,
          providerStatus,
          providerMessage,
          model,
          attemptedModels,
          attempts
        }
      }, 502, origin);
    }
    const result = await response.json();
    const text = result.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("\n") || "";
    let review;
    try { review = JSON.parse(text); } catch { return jsonResponse({ error: "Gemini returned invalid JSON" }, 502, origin); }
    const validationError = validateReview(review, facts);
    if (validationError) return jsonResponse({ error: "Review rejected", detail: validationError }, 422, origin);
    return jsonResponse({
      status: "ok",
      model,
      verified_fact_id_count: Object.keys(facts).length,
      review
    }, 200, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Request failed";
    return jsonResponse({ error: message.slice(0, 180) }, 400, origin);
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const allowedOrigins = (env.ALLOWED_ORIGINS || env.ALLOWED_ORIGIN || "").split(",").map(value => value.trim()).filter(Boolean);
    const allowedOrigin = origin && allowedOrigins.includes(origin) ? origin : null;
    const url = new URL(request.url);

    // Public read-only health check; browser navigation has no Origin header.
    if (url.pathname === "/health" && request.method === "GET" && !origin) {
      return new Response(JSON.stringify({ status: "ok", service: "boat-ai-gemini-review" }), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
      });
    }

    if (!allowedOrigin) return new Response("Forbidden", { status: 403 });
    const corsHeaders = {
      "Access-Control-Allow-Origin": allowedOrigin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
    if (url.pathname === "/health" && request.method === "GET") {
      return jsonResponse({ status: "ok", service: "boat-ai-gemini-review" }, 200, allowedOrigin);
    }
    if (url.pathname !== "/review" || request.method !== "POST") {
      return jsonResponse({ error: "Not found" }, 404, allowedOrigin);
    }
    if (!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) {
      return jsonResponse({ error: "Content-Type must be application/json" }, 415, allowedOrigin);
    }
    return handleReview(request, env, allowedOrigin, new URL(allowedOrigin).hostname);
  }
};
