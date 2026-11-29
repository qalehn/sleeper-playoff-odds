// Monte Carlo playoff-odds engine for Sleeper leagues.
// Pure functions, no DOM — runs in the browser and in Node tests.

export function buildModel(data, { halfLife = null } = {}) {
  const { league, rosters, users, matchupsByWeek } = data;
  const s = league.settings || {};
  const userById = new Map((users || []).map((u) => [u.user_id, u]));

  const teams = rosters
    .map((r) => {
      const u = userById.get(r.owner_id);
      const st = r.settings || {};
      return {
        rid: r.roster_id,
        name: (u && u.metadata && u.metadata.team_name) || (u && u.display_name) || `Team ${r.roster_id}`,
        owner: (u && u.display_name) || "",
        avatar: (u && u.avatar) || null,
        division: st.division || 0,
        wins: st.wins || 0,
        losses: st.losses || 0,
        ties: st.ties || 0,
        pf: (st.fpts || 0) + (st.fpts_decimal || 0) / 100,
        pa: (st.fpts_against || 0) + (st.fpts_against_decimal || 0) / 100,
      };
    })
    .sort((a, b) => a.rid - b.rid);
  const idx = new Map(teams.map((t, i) => [t.rid, i]));

  const startWeek = s.start_week || 1;
  const regEnd = (s.playoff_week_start || 15) - 1;
  const done = league.status === "complete" || league.status === "post_season";
  let lastScored = done ? regEnd : s.last_scored_leg != null ? s.last_scored_leg : Math.max(startWeek - 1, (s.leg || startWeek) - 1);
  lastScored = Math.min(lastScored, regEnd);

  // Score history from completed weeks
  const history = teams.map(() => []);
  for (let w = startWeek; w <= lastScored; w++) {
    for (const m of matchupsByWeek[w] || []) {
      const i = idx.get(m.roster_id);
      if (i == null || m.matchup_id == null) continue;
      history[i].push({ week: w, pts: Number(m.points) || 0 });
    }
  }

  // Remaining schedule
  const remaining = [];
  for (let w = lastScored + 1; w <= regEnd; w++) {
    const groups = new Map();
    for (const m of matchupsByWeek[w] || []) {
      if (m.matchup_id == null || !idx.has(m.roster_id)) continue;
      if (!groups.has(m.matchup_id)) groups.set(m.matchup_id, []);
      groups.get(m.matchup_id).push(idx.get(m.roster_id));
    }
    const games = [];
    const playing = new Set();
    for (const [mid, list] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
      list.forEach((i) => playing.add(i));
      if (list.length === 2) games.push({ key: `${w}-${mid}`, week: w, a: list[0], b: list[1] });
    }
    remaining.push({ week: w, games, teams: [...playing] });
  }

  // Scoring model: (optionally recency-weighted) mean & SD, shrunk toward league norms
  const all = history.flat().map((h) => h.pts);
  const leagueMean = all.length ? all.reduce((a, b) => a + b, 0) / all.length : 100;
  let ss = 0, dof = 0;
  history.forEach((h) => {
    if (h.length < 2) return;
    const m = h.reduce((a, b) => a + b.pts, 0) / h.length;
    h.forEach((x) => (ss += (x.pts - m) ** 2));
    dof += h.length - 1;
  });
  const pooledSD = dof > 0 ? Math.sqrt(ss / dof) : Math.max(10, leagueMean * 0.2);
  const K_MEAN = 2, K_SD = 4;
  teams.forEach((t, i) => {
    const h = history[i];
    if (!h.length) { t.mu = leagueMean; t.sd = pooledSD; t.games = 0; return; }
    const w = h.map((x) => (halfLife ? Math.pow(0.5, (lastScored - x.week) / halfLife) : 1));
    const sw = w.reduce((a, b) => a + b, 0);
    const sw2 = w.reduce((a, b) => a + b * b, 0);
    const neff = (sw * sw) / sw2;
    const m = h.reduce((a, x, k) => a + w[k] * x.pts, 0) / sw;
    const v = h.reduce((a, x, k) => a + w[k] * (x.pts - m) ** 2, 0) / sw;
    t.rawMean = m;
    t.mu = (neff * m + K_MEAN * leagueMean) / (neff + K_MEAN);
    t.sd = Math.sqrt((Math.max(neff - 1, 0) * v + K_SD * pooledSD ** 2) / (Math.max(neff - 1, 0) + K_SD));
    t.games = h.length;
  });

  // Live week: banked points + projections for starters who haven't played yet
  let live = null;
  if (data.live && remaining.length && remaining[0].week === data.live.week) {
    live = buildLive(data.live, matchupsByWeek[data.live.week] || [], teams, idx, league, leagueMean, pooledSD);
  }

  const playoffTeams = Math.min(s.playoff_teams || 6, teams.length);
  let bracket = 1;
  while (bracket < playoffTeams) bracket *= 2;

  return {
    league, teams, history, remaining, lastScored, regEnd, startWeek,
    playoffTeams, byes: bracket - playoffTeams,
    live,
    median: s.league_average_match === 1,
    divisions: s.divisions || 0,
    leagueMean, pooledSD,
  };
}

/**
 * Per-team live state for the in-progress week.
 * Starter status comes from the NFL schedule (complete / in_game / pre_game / bye).
 * Remaining points: Sleeper projection for players yet to play, half of what's left
 * of the projection for players mid-game. Variance scales with remaining projected
 * points, calibrated so a full lineup matches the league's weekly spread.
 * Without schedule/projection data it falls back to "starter has points = played"
 * and the team's per-starter average.
 */
export function buildLive(liveData, entries, teams, idx, league, leagueMean, pooledSD) {
  const rec = league.scoring_settings && league.scoring_settings.rec;
  const key = rec >= 1 ? "pts_ppr" : rec >= 0.5 ? "pts_half_ppr" : "pts_std";
  const proj = new Map();
  for (const p of liveData.projections || []) {
    proj.set(String(p.player_id), {
      pts: Number(p.stats && p.stats[key]) || 0,
      team: p.team || (p.player && p.player.team) || null,
    });
  }
  const status = new Map();
  for (const g of liveData.schedule || []) { status.set(g.home, g.status); status.set(g.away, g.status); }
  const haveSchedule = status.size > 0;
  const varPerPoint = (pooledSD * pooledSD) / Math.max(leagueMean, 1);
  const nflGames = liveData.schedule || [];

  const out = teams.map(() => null);
  for (const m of entries) {
    const i = idx.get(m.roster_id);
    if (i == null) continue;
    const starters = (m.starters || []).map(String);
    const sp = m.starters_points || [];
    const filled = starters.filter((pid) => pid && pid !== "0");
    const perSlot = teams[i].mu / Math.max(filled.length, 1);
    let base = 0, remMu = 0, left = 0, playing = 0, done = 0;
    starters.forEach((pid, k) => {
      if (!pid || pid === "0") return; // empty slot
      const cur = Number(sp[k]) || 0;
      base += cur;
      const pj = proj.get(pid);
      const nfl = (pj && pj.team) || (/^[A-Z]{2,3}$/.test(pid) ? pid : null); // team defenses use the team abbr as id
      let st = null;
      if (haveSchedule && nfl) st = status.get(nfl) || "bye";
      let mu;
      if (st === "complete" || st === "bye") { done++; return; }
      if (st === "in_game") { playing++; mu = 0.5 * Math.max(0, (pj ? pj.pts : perSlot) - cur); }
      else if (st === "pre_game") { left++; mu = pj ? pj.pts : perSlot; }
      else {
        if (cur !== 0) { done++; return; } // fallback: has points → played
        left++; mu = pj ? pj.pts : perSlot;
      }
      remMu += mu;
    });
    out[i] = { base, remMu, remSd: Math.sqrt(varPerPoint * remMu), left, playing, done, starters: filled.length };
  }
  return {
    week: liveData.week,
    teams: out,
    source: haveSchedule && proj.size ? "projections" : "fallback",
    nflDone: nflGames.filter((g) => g.status === "complete").length,
    nflTotal: nflGames.length,
    error: liveData.error || null,
  };
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Rank team indices by wins (ties = ½), then points for; division winners first if divisions exist.
export function rankTeams(wins, pf, teams, divisions) {
  const order = teams.map((_, i) => i).sort((x, y) => wins[y] - wins[x] || pf[y] - pf[x]);
  if (!divisions) return order;
  const seen = new Set(), winners = [];
  for (const i of order) {
    const d = teams[i].division;
    if (d && !seen.has(d)) { seen.add(d); winners.push(i); }
  }
  if (!winners.length) return order;
  const w = new Set(winners);
  return [...winners, ...order.filter((i) => !w.has(i))];
}

/**
 * locks: { [gameKey]: teamIndex } forces that team to win the head-to-head game.
 * focus: team index for the rooting guide (or null).
 */
export function simulate(model, { sims = 20000, locks = {}, focus = null, seed = 12345 } = {}) {
  const { teams, remaining, playoffTeams, byes, median, divisions } = model;
  const T = teams.length;
  const rand = mulberry32(seed);
  let spare = null;
  const normal = () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let u = 0; while (u === 0) u = rand();
    const r = Math.sqrt(-2 * Math.log(u)), th = 2 * Math.PI * rand();
    spare = r * Math.sin(th);
    return r * Math.cos(th);
  };

  const games = remaining.flatMap((wk) => wk.games);
  const G = games.length;
  const place = Array.from({ length: T }, () => new Float64Array(T));
  const winSum = new Float64Array(T);
  const aWins = new Float64Array(G);
  const condN = Array.from({ length: G }, () => [0, 0]);
  const condP = Array.from({ length: G }, () => [0, 0]);
  // condPlace[g][outcome][place] = sims where game g went that way AND focus finished in that place
  const condPlace = Array.from({ length: G }, () => [new Float64Array(T), new Float64Array(T)]);
  // condAhead[g][outcome][side] = sims where game g went that way AND team a (side 0) / b (side 1) finished ahead of focus
  const condAhead = Array.from({ length: G }, () => [[0, 0], [0, 0]]);
  const condFocusTop = Array.from({ length: G }, () => [0, 0]); // focus got the median win that week
  const gameWeekIdx = games.map((gm) => remaining.findIndex((wk) => wk.week === gm.week));
  const pos = new Int32Array(T);
  const gameOutcome = new Int8Array(G);

  // Median games: per remaining week, did each team finish in the top half?
  const W = remaining.length;
  const medOutcome = Array.from({ length: W }, () => new Int8Array(T)); // 1 = top half, 0 = bottom, -1 = not playing
  const medTop = Array.from({ length: W }, () => new Float64Array(T));
  const medN = Array.from({ length: W }, () => Array.from({ length: T }, () => [0, 0]));
  const medPlace = Array.from({ length: W }, () => Array.from({ length: T }, () => [new Float64Array(T), new Float64Array(T)]));
  const medAhead = Array.from({ length: W }, () => Array.from({ length: T }, () => [0, 0]));
  const medFocusTop = Array.from({ length: W }, () => Array.from({ length: T }, () => [0, 0]));

  // Focus team's remaining record (H2H + median wins gained) and where it finished
  const maxGain = W * (median ? 2 : 1);
  const gainPlace = Array.from({ length: maxGain + 1 }, () => new Float64Array(T));
  const gainN = new Float64Array(maxGain + 1);

  // Most common playoff seedings (ordered) and playoff fields (unordered)
  const seedings = new Map(), fields = new Map();

  const baseWins = teams.map((t) => t.wins + 0.5 * t.ties);
  const basePF = teams.map((t) => t.pf);
  const wins = new Float64Array(T), pf = new Float64Array(T), score = new Float64Array(T);

  for (let n = 0; n < sims; n++) {
    for (let i = 0; i < T; i++) { wins[i] = baseWins[i]; pf[i] = basePF[i]; }
    let g = 0, focusGain = 0;
    for (let wi = 0; wi < W; wi++) {
      const wk = remaining[wi];
      const lv = model.live && model.live.week === wk.week ? model.live.teams : null;
      for (const i of wk.teams) {
        const L = lv && lv[i];
        score[i] = L
          ? L.base + Math.max(0, L.remMu + L.remSd * normal())
          : Math.max(0, teams[i].mu + teams[i].sd * normal());
      }
      for (const gm of wk.games) {
        const lock = locks[gm.key];
        if (lock != null) {
          const loser = lock === gm.a ? gm.b : gm.a;
          if (score[lock] < score[loser]) { const tmp = score[lock]; score[lock] = score[loser]; score[loser] = tmp; }
        }
        const aw = score[gm.a] > score[gm.b];
        if (aw) { wins[gm.a] += 1; aWins[g] += 1; } else { wins[gm.b] += 1; }
        if ((aw ? gm.a : gm.b) === focus) focusGain += 1;
        gameOutcome[g] = aw ? 0 : 1;
        g++;
      }
      if (median && wk.teams.length > 1) {
        const sorted = [...wk.teams].sort((x, y) => score[y] - score[x]);
        const half = Math.floor(sorted.length / 2);
        const mo = medOutcome[wi];
        mo.fill(-1);
        for (let k = 0; k < sorted.length; k++) mo[sorted[k]] = k < half ? 1 : 0;
        for (let k = 0; k < half; k++) { wins[sorted[k]] += 1; medTop[wi][sorted[k]] += 1; }
        if (focus != null && mo[focus] === 1) focusGain += 1;
      }
      for (const i of wk.teams) pf[i] += score[i];
    }
    const order = rankTeams(wins, pf, teams, divisions);
    let focusPlace = -1;
    for (let p = 0; p < T; p++) {
      place[order[p]][p] += 1;
      if (order[p] === focus) focusPlace = p;
      pos[order[p]] = p;
    }
    for (let i = 0; i < T; i++) winSum[i] += wins[i];
    if (focus != null) {
      const focusIn = focusPlace < playoffTeams ? 1 : 0;
      for (let k = 0; k < G; k++) {
        const o = gameOutcome[k];
        condN[k][o] += 1; condP[k][o] += focusIn; condPlace[k][o][focusPlace] += 1;
        if (pos[games[k].a] < focusPlace) condAhead[k][o][0] += 1;
        if (pos[games[k].b] < focusPlace) condAhead[k][o][1] += 1;
        if (median && medOutcome[gameWeekIdx[k]][focus] === 1) condFocusTop[k][o] += 1;
      }
      if (median) {
        for (let wi = 0; wi < W; wi++) {
          const mo = medOutcome[wi];
          for (let i = 0; i < T; i++) {
            const o = mo[i];
            if (o < 0) continue;
            medN[wi][i][o] += 1; medPlace[wi][i][o][focusPlace] += 1;
            if (pos[i] < focusPlace) medAhead[wi][i][o] += 1;
            if (mo[focus] === 1) medFocusTop[wi][i][o] += 1;
          }
        }
      }
      gainN[focusGain] += 1; gainPlace[focusGain][focusPlace] += 1;
    }
    const sKey = order.slice(0, playoffTeams).join(",");
    seedings.set(sKey, (seedings.get(sKey) || 0) + 1);
    const fKey = order.slice(0, playoffTeams).sort((x, y) => x - y).join(",");
    fields.set(fKey, (fields.get(fKey) || 0) + 1);
  }

  const teamResults = teams.map((t, i) => {
    const dist = Array.from(place[i], (c) => c / sims);
    const sum = (from, to) => dist.slice(from, to).reduce((a, b) => a + b, 0);
    return {
      i, rid: t.rid,
      playoff: sum(0, playoffTeams),
      bye: byes > 0 ? sum(0, byes) : null,
      top: dist[0],
      dist,
      avgSeed: dist.reduce((a, p, k) => a + p * (k + 1), 0),
      projWins: winSum[i] / sims,
    };
  });

  const gameResults = games.map((gm, k) => ({
    ...gm,
    pA: aWins[k] / sims,
    locked: locks[gm.key] != null ? locks[gm.key] : null,
    focusIfA: condN[k][0] ? condP[k][0] / condN[k][0] : null,
    focusIfB: condN[k][1] ? condP[k][1] / condN[k][1] : null,
    // focus team's finishing-place distribution given each outcome (null if outcome never happened)
    focusDistIfA: condN[k][0] ? Array.from(condPlace[k][0], (c) => c / condN[k][0]) : null,
    focusDistIfB: condN[k][1] ? Array.from(condPlace[k][1], (c) => c / condN[k][1]) : null,
    // P(team a / team b finishes ahead of focus | outcome); [aAhead, bAhead]
    aheadIfA: condN[k][0] ? condAhead[k][0].map((c) => c / condN[k][0]) : null,
    aheadIfB: condN[k][1] ? condAhead[k][1].map((c) => c / condN[k][1]) : null,
    // P(focus gets the median win that week | outcome)
    focusTopIfA: median && condN[k][0] ? condFocusTop[k][0] / condN[k][0] : null,
    focusTopIfB: median && condN[k][1] ? condFocusTop[k][1] / condN[k][1] : null,
  }));

  const norm = (arr, n) => (n ? Array.from(arr, (c) => c / n) : null);
  const medianResults = median
    ? remaining.flatMap((wk, wi) => wk.teams.map((i) => ({
        key: `med-${wk.week}-${i}`, week: wk.week, team: i,
        pTop: medTop[wi][i] / sims,
        focusDistIfTop: norm(medPlace[wi][i][1], medN[wi][i][1]),
        focusDistIfBottom: norm(medPlace[wi][i][0], medN[wi][i][0]),
        // P(this team finishes ahead of focus | top half / bottom half)
        aheadIfTop: medN[wi][i][1] ? medAhead[wi][i][1] / medN[wi][i][1] : null,
        aheadIfBottom: medN[wi][i][0] ? medAhead[wi][i][0] / medN[wi][i][0] : null,
        // P(focus gets the median win that week | this team top half / bottom half)
        focusTopIfTop: medN[wi][i][1] ? medFocusTop[wi][i][1] / medN[wi][i][1] : null,
        focusTopIfBottom: medN[wi][i][0] ? medFocusTop[wi][i][0] / medN[wi][i][0] : null,
      })))
    : [];

  const focusRecord = focus == null ? [] : Array.from(gainN, (n, k) => ({
    wins: k, losses: maxGain - k, p: n / sims, dist: norm(gainPlace[k], n),
  })).filter((x) => x.p > 0);

  const top = (map, n) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)
    .map(([k, c]) => ({ teams: k.split(",").map(Number), p: c / sims }));

  return {
    teams: teamResults, games: gameResults, medians: medianResults, focusRecord,
    topSeedings: top(seedings, 3000), topFields: top(fields, 8),
    distinctSeedings: seedings.size, distinctFields: fields.size, sims,
  };
}

/**
 * Targets are finishing-place ranges:
 *   "playoff" · "bye" · "eq:N" (exactly N) · "le:N" (N or better) · "range:A-B" (A through B)
 * parseTarget returns the 1-indexed inclusive range, or null if invalid.
 */
export function parseTarget(target, model) {
  const T = model.teams.length;
  let lo, hi;
  if (target === "playoff") { lo = 1; hi = model.playoffTeams; }
  else if (target === "bye") { if (!model.byes) return null; lo = 1; hi = model.byes; }
  else {
    let mm;
    if ((mm = /^eq:(\d+)$/.exec(target))) { lo = hi = Number(mm[1]); }
    else if ((mm = /^le:(\d+)$/.exec(target))) { lo = 1; hi = Number(mm[1]); }
    else if ((mm = /^range:(\d+)-(\d+)$/.exec(target))) { lo = Number(mm[1]); hi = Number(mm[2]); }
    else return null;
  }
  if (lo < 1 || hi > T || lo > hi) return null;
  return { lo, hi };
}

/** Probability that a finishing-place distribution lands in the target range. */
export function targetProb(dist, target, model) {
  if (!dist) return null;
  const r = parseTarget(target, model);
  if (!r) return null;
  let p = 0;
  for (let k = r.lo - 1; k < r.hi; k++) p += dist[k] || 0;
  return p;
}

export function targetLabel(target, model) {
  const ord = (n) => { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
  if (target === "playoff") return "making the playoffs";
  if (target === "bye") return "a first-round bye";
  const r = parseTarget(target, model);
  if (!r) return target;
  if (r.lo === r.hi) return r.lo === 1 ? "the #1 seed" : `exactly the ${ord(r.lo)} seed`;
  if (r.lo === 1) return `the ${ord(r.hi)} seed or better`;
  return `a ${ord(r.lo)}–${ord(r.hi)} seed`;
}
