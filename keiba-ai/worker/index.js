/**
 * KEIBA AI API - Cloudflare Worker
 *
 * 初期版: ヘルスチェックとAPIの土台。
 * まだJRAデータの取得は実装していません。
 * データソースの利用条件・安定性を確認してから接続します。
 */

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export default {
  async fetch(request, env, ctx) {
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
        version: "0.1.0",
        status: "starter",
        dataSourceConnected: false,
        message: "API server is running. JRA data integration is not configured yet.",
        supportedScope: "JRA graded stakes races only",
        updatedAt: new Date().toISOString(),
      });
    }

    if (url.pathname === "/api/status") {
      return json({
        ok: true,
        dataSourceConnected: false,
        features: {
          gradedRaceCalendar: false,
          raceCard: false,
          odds: false,
          results: false,
        },
        note: "No race data is fabricated. Connect a permitted and reliable data source before enabling predictions.",
      });
    }

    return json({
      ok: false,
      error: "Not found",
      availableEndpoints: ["/health", "/api/status"],
    }, 404);
  },
};
