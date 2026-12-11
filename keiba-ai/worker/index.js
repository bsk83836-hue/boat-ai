/**
 * KEIBA AI API - Cloudflare Worker
 *
 * 重賞カレンダー取得の初期実装。
 * JRAの公開重賞一覧ページのみを低頻度・キャッシュ付きで参照します。
 * 出馬表・オッズ・会員向け情報の取得は行いません。
 */

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function decodeHtml(value) {
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/\s+/g, " ")
    .trim();
}

function parseGradedRaces(html, year) {
  const races = [];
  const rows = html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];

  for (const row of rows) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
      .map((match) => decodeHtml(match[1]));

    if (cells.length < 7) continue;

    const dateText = cells[0];
    const raceLabel = cells[1];
    if (!/^\d{1,2}月\d{1,2}日/.test(dateText)) continue;
    if (!/^G[ⅠⅡⅢ]/.test(raceLabel)) continue;

    const dateMatch = dateText.match(/^(\d{1,2})月(\d{1,2})日/);
    if (!dateMatch) continue;

    const gradeMatch = raceLabel.match(/^(G[ⅠⅡⅢ])/);
    const raceName = raceLabel.replace(/^G[ⅠⅡⅢ]\s*/, "").trim();

    races.push({
      date: `${year}-${String(Number(dateMatch[1])).padStart(2, "0")}-${String(Number(dateMatch[2])).padStart(2, "0")}`,
      dateLabel: dateText,
      grade: gradeMatch ? gradeMatch[1] : null,
      name: raceName,
      venue: cells[2] || null,
      ageCondition: cells[3] || null,
      course: cells[4] || null,
      winner: cells[5] || null,
      jockey: cells[6] || null,
      resultAvailable: Boolean(cells[7] && cells[7] !== "-"),
    });
  }

  return races;
}

async function getGradedRaceCalendar(year) {
  // Both hosts below are official JRA public sites. This is an alternate
  // published host, not an attempt to evade access controls.
  const sources = [
    `https://jra.jp/datafile/seiseki/replay/${year}/jyusyo.html`,
    `https://www.jra.go.jp/datafile/seiseki/replay/${year}/jyusyo.html`,
  ];
  const cacheKey = new Request(`https://keiba-ai-api.internal/cache/graded-calendar/${year}`);
  const cache = caches.default;

  const cached = await cache.match(cacheKey);
  if (cached) {
    const data = await cached.json();
    return json({ ...data, cache: "HIT" }, 200, {
      "Cache-Control": "public, max-age=3600",
    });
  }

  const failures = [];
  for (const sourceUrl of sources) {
    let upstream;
    try {
      upstream = await fetch(sourceUrl, {
        headers: {
          "User-Agent": "KEIBA-AI-private-calendar/0.2.1 (personal use)",
          "Accept": "text/html",
        },
        cf: { cacheTtl: 21600, cacheEverything: true },
      });
    } catch (error) {
      failures.push({
        source: sourceUrl,
        error: error instanceof Error ? error.message : "Network error",
      });
      continue;
    }

    if (!upstream.ok) {
      failures.push({ source: sourceUrl, upstreamStatus: upstream.status });
      continue;
    }

    const html = await upstream.text();
    const races = parseGradedRaces(html, year);

    if (races.length === 0) {
      failures.push({
        source: sourceUrl,
        error: "Page loaded, but no graded races matched the expected table format.",
      });
      continue;
    }

    const payload = {
      ok: true,
      year,
      count: races.length,
      races,
      source: sourceUrl,
      fetchedAt: new Date().toISOString(),
      cache: "MISS",
      note: "Public JRA graded-race listing only. Entries and odds are not included.",
    };

    const cacheResponse = new Response(JSON.stringify(payload), {
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=21600" },
    });
    await cache.put(cacheKey, cacheResponse);

    return json(payload, 200, { "Cache-Control": "public, max-age=3600" });
  }

  return json({
    ok: false,
    error: "All official JRA public calendar sources were unavailable or could not be parsed.",
    attempts: failures,
    note: "No access-control bypass is attempted. If the official hosts reject Worker requests, use an authorized data source or a manual official download workflow.",
  }, 502);
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (request.method !== "GET") {
      return json({ ok: false, error: "Method not allowed" }, 405);
    }

    if (url.pathname === "/" || url.pathname === "/health") {
      return json({
        ok: true,
        service: "KEIBA AI API",
        version: "0.2.1",
        status: "calendar-prototype",
        dataSourceConnected: false,
        supportedScope: "JRA graded stakes races only",
        implemented: ["public graded-race calendar prototype"],
        notImplemented: ["race card", "odds", "horse history", "results import", "prediction engine"],
        updatedAt: new Date().toISOString(),
      });
    }

    if (url.pathname === "/api/status") {
      return json({
        ok: true,
        dataSourceConnected: false,
        features: {
          gradedRaceCalendar: "prototype",
          raceCard: false,
          odds: false,
          results: false,
        },
        note: "Calendar source is a public JRA page and must be verified in deployment. No race data is fabricated.",
      });
    }

    if (url.pathname === "/api/calendar") {
      const yearValue = url.searchParams.get("year") || String(new Date().getFullYear());
      if (!/^20\d{2}$/.test(yearValue)) {
        return json({ ok: false, error: "Invalid year. Use YYYY." }, 400);
      }
      const year = Number(yearValue);
      if (year < 2002 || year > new Date().getFullYear() + 1) {
        return json({ ok: false, error: "Year is outside the supported range." }, 400);
      }
      try {
        return await getGradedRaceCalendar(year);
      } catch (error) {
        return json({
          ok: false,
          error: "Calendar retrieval failed",
          detail: error instanceof Error ? error.message : "Unknown error",
        }, 502);
      }
    }

    return json({
      ok: false,
      error: "Not found",
      availableEndpoints: ["/health", "/api/status", "/api/calendar?year=2026"],
    }, 404);
  },
};
