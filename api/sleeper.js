// Vercel Function: thin, read-only proxy to the public Sleeper APIs.
// GET /api/sleeper?path=league/<id>/rosters
// GET /api/sleeper?host=com&path=schedule/nfl/regular/2026
const RULES = {
  app: { base: "https://api.sleeper.app/v1/", allow: /^(league\/\d+(\/(rosters|users|matchups\/\d{1,2}))?|state\/nfl)$/ },
  com: { base: "https://api.sleeper.com/", allow: /^(schedule\/nfl\/regular\/\d{4}|projections\/nfl\/\d{4}\/\d{1,2})$/ },
};
const POSITIONS = ["QB", "RB", "WR", "TE", "K", "DEF", "DL", "LB", "DB"];

export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const rule = RULES[params.get("host") || "app"];
  const path = params.get("path") || "";
  if (!rule || !rule.allow.test(path)) {
    return Response.json({ error: "Path not allowed" }, { status: 400 });
  }
  const query = path.startsWith("projections/")
    ? "?season_type=regular&" + POSITIONS.map((p) => `position[]=${p}`).join("&")
    : "";
  const upstream = await fetch(rule.base + path + query, { headers: { accept: "application/json" } });
  const body = await upstream.text();
  return new Response(body, {
    status: upstream.status,
    headers: {
      "content-type": "application/json",
      // short cache so live scores stay fresh
      "cache-control": "public, s-maxage=60, stale-while-revalidate=300",
    },
  });
}
