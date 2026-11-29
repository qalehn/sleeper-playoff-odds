// Sleeper API loader. Tries the public APIs directly; falls back to the
// Vercel proxy at /api/sleeper if the browser request fails.
const HOSTS = { app: "https://api.sleeper.app/v1/", com: "https://api.sleeper.com/" };
const POSITIONS = ["QB", "RB", "WR", "TE", "K", "DEF", "DL", "LB", "DB"];

async function get(path, host = "app") {
  const query = path.startsWith("projections/")
    ? "?season_type=regular&" + POSITIONS.map((p) => `position[]=${p}`).join("&")
    : "";
  try {
    const r = await fetch(HOSTS[host] + path + query);
    if (!r.ok) throw new Error(String(r.status));
    return await r.json();
  } catch (e) {
    const r = await fetch(`/api/sleeper?host=${host}&path=${encodeURIComponent(path)}`);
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

  const data = { league, rosters: rosters || [], users: users || [], matchupsByWeek, live: null };

  // Live week: the first unfinished regular-season week, if any points are already on the board.
  const done = league.status === "complete" || league.status === "post_season";
  const lastScored = s.last_scored_leg != null ? s.last_scored_leg : (s.leg || start) - 1;
  const liveWeek = lastScored + 1;
  if (!done && liveWeek >= start && liveWeek <= regEnd) {
    const started = (matchupsByWeek[liveWeek] || []).some((m) => Number(m.points) !== 0);
    if (started) {
      const live = { week: liveWeek, schedule: null, projections: null, error: null };
      try {
        const [schedule, projections] = await Promise.all([
          get(`schedule/nfl/regular/${league.season}`, "com"),
          get(`projections/nfl/${league.season}/${liveWeek}`, "com"),
        ]);
        live.schedule = (schedule || []).filter((g) => g.week === liveWeek);
        live.projections = projections || [];
      } catch (e) {
        live.error = e.message || String(e);
      }
      data.live = live;
    }
  }
  return data;
}
