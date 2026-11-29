// Vercel Function: thin, read-only proxy to the public Sleeper API.
// GET /api/sleeper?path=league/<id>/rosters
const ALLOWED = /^(league\/\d+(\/(rosters|users|matchups\/\d{1,2}))?|state\/nfl)$/;

export async function GET(request) {
  const path = new URL(request.url).searchParams.get("path") || "";
  if (!ALLOWED.test(path)) {
    return Response.json({ error: "Path not allowed" }, { status: 400 });
  }
  const upstream = await fetch(`https://api.sleeper.app/v1/${path}`, {
    headers: { accept: "application/json" },
  });
  const body = await upstream.text();
  return new Response(body, {
    status: upstream.status,
    headers: {
      "content-type": "application/json",
      "cache-control": "public, s-maxage=120, stale-while-revalidate=600",
    },
  });
}
