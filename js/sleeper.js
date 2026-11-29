// Sleeper API loader. Tries the public API directly; falls back to the
// Vercel proxy at /api/sleeper if the browser request fails.
const BASE = "https://api.sleeper.app/v1/";

async function get(path) {
  try {
    const r = await fetch(BASE + path);
    if (!r.ok) throw new Error(String(r.status));
    return await r.json();
  } catch (e) {
    const r = await fetch("/api/sleeper?path=" + encodeURIComponent(path));
    if (!r.ok) throw new Error(`Sleeper request failed for ${path} (${r.status})`);
    return r.json();
  }
}

export async function loadLeague(leagueId) {
  const league = await get(`league/${leagueId}`);
  if (!league || !league.settings) throw new Error(`League ${leagueId} wasn't found on Sleeper.`);
  const [rosters, users] = await Promise.all([get(`league/${leagueId}/rosters`), get(`league/${leagueId}/users`)]);
  const s = league.settings;
  const start = s.start_week || 1;
  const regEnd = (s.playoff_week_start || 15) - 1;
  const weeks = [];
  for (let w = start; w <= regEnd; w++) weeks.push(w);
  const lists = await Promise.all(weeks.map((w) => get(`league/${leagueId}/matchups/${w}`).then((x) => x || [])));
  const matchupsByWeek = {};
  weeks.forEach((w, i) => (matchupsByWeek[w] = lists[i]));
  return { league, rosters: rosters || [], users: users || [], matchupsByWeek };
}
