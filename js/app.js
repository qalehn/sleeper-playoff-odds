import { loadLeague } from "./sleeper.js";
import { buildModel, simulate, targetProb, targetLabel, parseTarget } from "./sim.js";

// ---- Defaults (edit these for your league) ----
const DEFAULT_LEAGUE = "1312546085192867840";
const DEFAULT_USERNAME = "qalehn1997"; // pre-selects this Sleeper user's team

const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

// Everything below is per league: the URL always carries ?league=<id>, and the
// team / target / model you pick are remembered per league ID on this device.
const prefsKey = (id) => `prefs:${id}`;
function readPrefs(id) {
  try {
    const p = JSON.parse(store.get(prefsKey(id)) || "null");
    if (p) return p;
  } catch {}
  const legacyTeam = store.get(`focus:${id}`); // from earlier versions
  return legacyTeam ? { team: Number(legacyTeam) } : {};
}
function savePrefs() {
  if (!state.model || state.viewingLink) return; // don't let someone's shared link overwrite your settings
  store.set(prefsKey(state.leagueId), JSON.stringify({
    team: state.focus != null ? state.model.teams[state.focus].rid : null,
    target: state.target,
    model: state.modelType,
  }));
}

const state = {
  leagueId: DEFAULT_LEAGUE,
  data: null,
  model: null,
  focus: null, // team index
  wantTeam: undefined, // roster_id to select once the league loads (null = none, undefined = auto)
  locks: {},
  modelType: "season",
  target: "playoff", // playoff | bye | eq:N | le:N | range:A-B
  sims: 25000,
  result: null,
  expanded: new Set(), // rooting-guide rows with their explanation open
  baseline: null,
};

const pct = (p, digits = 1) => {
  if (p == null) return `<span class="muted" data-tip="Too rare in the simulations to estimate">n/a</span>`;
  if (p === 0) return "0%";
  if (p === 1) return "100%";
  if (p < 0.001) return "<0.1%";
  if (p > 0.999) return ">99.9%";
  return (p * 100).toFixed(p < 0.1 || p > 0.9 ? digits : 0) + "%";
};
const pts = (d) => (d >= 0 ? "+" : "−") + Math.abs(d * 100).toFixed(1) + " pp";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ord = (n) => { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const avatar = (t, size = "") =>
  t.avatar
    ? `<img class="av ${size}" src="https://sleepercdn.com/avatars/thumbs/${esc(t.avatar)}" alt="" loading="lazy" />`
    : `<span class="av ${size} av-blank">${esc(t.name.slice(0, 1))}</span>`;
const record = (t) => `${t.wins}-${t.losses}${t.ties ? "-" + t.ties : ""}`;

// Switch to a league. Settings come from the URL when it names this league
// (shared links, back/forward), otherwise from what you last used for it.
function openLeague(id, { fromUrl = false, push = false } = {}) {
  const url = new URLSearchParams(location.search);
  const prefs = readPrefs(id);
  const useUrl = fromUrl && url.get("league") === id;
  state.leagueId = id;
  state.locks = {};
  state.expanded = new Set();
  state.data = state.model = state.result = state.baseline = null;
  state.focus = null;
  // A link that carries settings (team/target/model) is a complete snapshot of what
  // the sender saw: anything it leaves out means the default, not this device's prefs.
  const snapshot = useUrl && ["team", "target", "model"].some((k) => url.has(k));
  state.viewingLink = snapshot; // cleared as soon as you change something yourself
  if (snapshot) {
    state.wantTeam = url.has("team") ? Number(url.get("team")) : null;
    state.target = url.get("target") || "playoff";
    state.modelType = url.get("model") || "season";
  } else {
    state.wantTeam = prefs.team !== undefined ? prefs.team : undefined;
    state.target = prefs.target || "playoff";
    state.modelType = prefs.model || "season";
  }
  $("leagueInput").value = id;
  $("modelSelect").value = state.modelType;
  if (push) history.pushState(null, "", `?league=${id}`);
  load();
}

function updateUrl() {
  const p = new URLSearchParams();
  p.set("league", state.leagueId);
  if (state.focus != null) p.set("team", state.model.teams[state.focus].rid);
  if (state.modelType !== "season") p.set("model", state.modelType);
  if (state.target !== "playoff") p.set("target", state.target);
  history.replaceState(null, "", "?" + p.toString());
  savePrefs();
}

async function init() {
  $("leagueForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const id = $("leagueInput").value.trim().match(/\d{6,}/);
    if (!id) return showError("Paste a Sleeper league ID or league URL.");
    if (id[0] === state.leagueId) return load();
    openLeague(id[0], { push: true });
  });
  window.addEventListener("popstate", () => {
    const id = new URLSearchParams(location.search).get("league") || DEFAULT_LEAGUE;
    openLeague(id, { fromUrl: true });
  });
  // any change you make yourself becomes your saved setting for this league
  for (const ev of ["change"]) document.querySelector(".viz-root").addEventListener(ev, (e) => {
    if (e.target.closest("#focusSelect, #modelSelect, .target-pick")) state.viewingLink = false;
  }, true);
  $("focusSelect").addEventListener("change", (e) => {
    state.focus = e.target.value === "" ? null : Number(e.target.value);
    run();
  });
  $("modelSelect").addEventListener("change", (e) => { state.modelType = e.target.value; rebuild(); });
  $("simsSelect").addEventListener("change", (e) => { state.sims = Number(e.target.value); run(); });
  $("focusCard").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-why]");
    if (!btn) return;
    const key = btn.dataset.why, box = btn.parentElement.querySelector(".why");
    const open = !state.expanded.has(key);
    if (open) state.expanded.add(key); else state.expanded.delete(key);
    btn.setAttribute("aria-expanded", String(open));
    btn.textContent = open ? "−" : "+";
    box.hidden = !open;
  });
  $("focusCard").addEventListener("change", (e) => {
    if (!e.target.closest(".target-pick")) return;
    const mode = $("targetMode").value;
    const n1 = $("targetSeed") ? Number($("targetSeed").value) : 1;
    const n2 = $("targetSeedTo") ? Number($("targetSeedTo").value) : n1;
    if (mode === "playoff" || mode === "bye") state.target = mode;
    else if (mode === "range") {
      // switching into range mode: default to the chosen seed through the playoff cut
      const from = e.target.id === "targetMode" ? n1 : Math.min(n1, n2);
      const to = e.target.id === "targetMode" ? Math.max(n1, state.model.playoffTeams) : Math.max(n1, n2);
      state.target = `range:${from}-${to}`;
    } else state.target = `${mode}:${n1}`;
    renderFocus(state.model, state.result, state.baseline); // no re-sim needed
    renderOutcomes(state.model, state.result);
    updateUrl();
  });
  $("refreshBtn").addEventListener("click", () => load({ refresh: true }));
  $("resetLocks").addEventListener("click", () => { state.locks = {}; run(); });
  $("schedule").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-game]");
    if (!btn) return;
    const key = btn.dataset.game, i = Number(btn.dataset.team);
    if (state.locks[key] === i) delete state.locks[key]; else state.locks[key] = i;
    run();
  });
  setupTooltips();
  const urlLeague = new URLSearchParams(location.search).get("league");
  openLeague(urlLeague && /^\d{6,}$/.test(urlLeague) ? urlLeague : DEFAULT_LEAGUE, { fromUrl: true });
}

let loadSeq = 0;
async function load({ refresh = false } = {}) {
  const seq = ++loadSeq, leagueId = state.leagueId;
  showError(null);
  setStatus(refresh ? "Refreshing live scores…" : "Loading from Sleeper…");
  let data;
  try {
    data = await loadLeague(leagueId);
  } catch (err) {
    if (seq !== loadSeq) return; // a newer load (e.g. another league) took over
    setStatus("");
    $("title").textContent = "Couldn't load league";
    return showError(err.message || String(err));
  }
  if (seq !== loadSeq || leagueId !== state.leagueId) return; // stale response
  state.data = data;
  state.loadedAt = new Date();
  rebuild(!refresh);
  scheduleAutoRefresh();
}

let refreshTimer = null;
function scheduleAutoRefresh() {
  clearTimeout(refreshTimer);
  if (!state.data || !state.data.live) return;
  refreshTimer = setTimeout(() => {
    if (document.visibilityState === "visible") load({ refresh: true });
    else scheduleAutoRefresh();
  }, 5 * 60 * 1000);
}

function rebuild(pickFocus = false) {
  state.model = buildModel(state.data, { halfLife: state.modelType === "recent" ? 3 : null });
  const teams = state.model.teams;
  if (pickFocus) {
    let f = state.wantTeam != null ? teams.findIndex((t) => t.rid === state.wantTeam) : -1;
    // nothing chosen yet for this league: pre-select your own team if you're in it
    if (f < 0 && state.wantTeam === undefined) f = teams.findIndex((t) => t.owner.toLowerCase() === DEFAULT_USERNAME.toLowerCase());
    state.focus = f >= 0 ? f : null;
    const sel = $("focusSelect");
    sel.innerHTML = `<option value="">— none —</option>` +
      [...teams.keys()].sort((a, b) => teams[a].name.localeCompare(teams[b].name))
        .map((i) => `<option value="${i}">${esc(teams[i].name)}</option>`).join("");
  }
  $("focusSelect").value = state.focus == null ? "" : String(state.focus);
  if (!validTarget(state.target, state.model)) state.target = "playoff";
  renderHeader();
  run();
}

function run() {
  setStatus("Simulating…");
  // let the status paint before the (fast, synchronous) simulation
  setTimeout(() => {
    const t0 = performance.now();
    const opts = { sims: state.sims, focus: state.focus };
    state.result = simulate(state.model, { ...opts, locks: state.locks });
    state.baseline = Object.keys(state.locks).length ? simulate(state.model, opts) : null;
    render();
    updateUrl();
    setStatus(`${state.sims.toLocaleString()} sims in ${Math.round(performance.now() - t0)} ms`);
  }, 10);
}

function renderHeader() {
  const m = state.model, l = m.league;
  $("eyebrow").textContent = `${l.season} season · Sleeper`;
  $("title").textContent = l.name;
  const left = m.remaining.length;
  const parts = [
    `${m.teams.length} teams`,
    `top ${m.playoffTeams} make the playoffs${m.byes ? `, top ${m.byes} get byes` : ""}`,
    m.median ? "H2H + median game each week" : "head-to-head",
    left ? `${left} regular-season week${left > 1 ? "s" : ""} left (Wk ${m.lastScored + 1}–${m.regEnd})` : "regular season complete",
  ];
  $("subtitle").textContent = parts.join(" · ");
  renderLiveBanner(m);
  document.title = `Playoff Odds · ${l.name}`;
  $("methodText").innerHTML =
    `Every remaining week is simulated ${state.sims.toLocaleString()} times. Each team's weekly score is drawn from a normal distribution ` +
    `based on its ${state.modelType === "recent" ? "recency-weighted (3-week half-life)" : "season"} scoring average and spread through Week ${m.lastScored}, ` +
    `shrunk toward the league norm (${m.leagueMean.toFixed(1)} ± ${m.pooledSD.toFixed(1)} pts) so small samples don't overreact. ` +
    (m.live ? `For the live Week ${m.live.week}, points already scored are locked in and only starters who haven't finished are simulated, using Sleeper's player projections. Those projections may not match your league's exact scoring. ` : "") +
    (m.median ? "Each week the higher scorer wins the head-to-head and the top half of scorers also bank a median win. " : "") +
    `Seeds are ordered by wins, then total points for${m.divisions ? ", with division winners seeded first" : ""}. ` +
    `“100%” and “0%” mean it happened in every simulation, not that it's mathematically clinched. ` +
    `The model doesn't know about injuries, byes, or trades, so treat it as a baseline.`;
}

function renderLiveBanner(m) {
  const el = $("liveBanner");
  const L = m.live;
  if (!L) { el.hidden = true; return; }
  el.hidden = false;
  const time = state.loadedAt ? state.loadedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  const how = L.source === "projections"
    ? `${L.nflDone} of ${L.nflTotal} NFL games are final. Points already scored are locked in, and starters still to play are simulated from Sleeper's projections.`
    : `Couldn't load the NFL schedule or projections${L.error ? ` (${esc(L.error)})` : ""}, so starters with points count as played and the rest use each team's per-starter average.`;
  el.innerHTML = `<span class="live-dot" aria-hidden="true"></span><div><b>Week ${L.week} is live.</b> ${how}
    <span class="muted">Updated ${time}${state.data && state.data.live ? " · refreshes every 5 min" : ""}.</span></div>`;
}

function render() {
  const { model: m, result: r, baseline: b } = state;
  $("resetLocks").hidden = !Object.keys(state.locks).length;
  $("resetLocks").textContent = `Clear ${Object.keys(state.locks).length} what-if${Object.keys(state.locks).length > 1 ? "s" : ""}`;
  renderFocus(m, r, b);
  renderOutcomes(m, r);
  renderStandings(m, r, b);
  renderSchedule(m, r);
}

function renderFocus(m, r, b) {
  const card = $("focusCard");
  if (state.focus == null) { card.hidden = true; return; }
  card.hidden = false;
  const t = m.teams[state.focus], tr = r.teams[state.focus], br = b && b.teams[state.focus];
  const delta = (k) => (br && Math.abs(tr[k] - br[k]) >= 0.0005 ? `<span class="delta ${tr[k] >= br[k] ? "up" : "down"}">${pts(tr[k] - br[k])} with what-ifs</span>` : "");
  const curRank = currentOrder(m).indexOf(state.focus) + 1;

  const target = state.target;
  const tLabel = targetLabel(target, m);
  const tProb = (dist) => targetProb(dist, target, m);
  const tNow = tProb(tr.dist), tBase = br ? tProb(br.dist) : null;
  const tDelta = tBase != null && Math.abs(tNow - tBase) >= 0.0005
    ? `<span class="delta ${tNow >= tBase ? "up" : "down"}">${pts(tNow - tBase)} with what-ifs</span>` : "";

  const f = state.focus;
  const items = [];
  for (const g of r.games) {
    if (g.locked != null) continue;
    const pa = tProb(g.focusDistIfA), pb = tProb(g.focusDistIfB);
    const mine = g.a === f || g.b === f;
    if ((pa == null || pb == null) && !mine) continue; // one side never happens → no rooting value
    items.push({ kind: "h2h", week: g.week, g, pa, pb, pA: g.pA, mine });
  }
  for (const md of r.medians || []) {
    const pa = tProb(md.focusDistIfTop), pb = tProb(md.focusDistIfBottom);
    const mine = md.team === f;
    if ((pa == null || pb == null) && !mine) continue;
    items.push({ kind: "med", week: md.week, md, pa, pb, pA: md.pTop, mine });
  }
  // Conditional odds from a handful of simulated seasons are noise. Require each side of a
  // result to show up in at least MIN_SIMS seasons before treating its swing as real.
  const MIN_SIMS = 300;
  items.forEach((x) => {
    const nA = x.pA * r.sims, nB = (1 - x.pA) * r.sims;
    if (nA < MIN_SIMS) x.pa = null;
    if (nB < MIN_SIMS) x.pb = null;
    x.rare = x.pa == null || x.pb == null;
  });
  items.forEach((x) => {
    x.aBetter = (x.pa ?? -1) >= (x.pb ?? -1);
    x.hi = Math.max(x.pa, x.pb); x.lo = Math.min(x.pa, x.pb);
    x.impact = x.pa == null || x.pb == null ? 0 : x.hi - x.lo;
    x.pBetter = x.aBetter ? x.pA : 1 - x.pA; // how likely the outcome you're rooting for is
  });
  const own = items.filter((x) => x.mine).sort((a, b) => a.week - b.week || (a.kind === "h2h" ? -1 : 1));
  const others = items.filter((x) => !x.mine);
  // pick the 10 most impactful results, then list them chronologically (biggest swing first within a week)
  const rareCount = others.filter((x) => x.rare).length;
  const root = others.filter((x) => !x.rare && x.impact >= 0.005).sort((a, b) => b.impact - a.impact).slice(0, 10)
    .sort((a, b) => a.week - b.week || b.impact - a.impact);
  const quiet = others.filter((x) => !x.rare && x.impact < 0.005).length;

  const ownLine = (x) => {
    if (x.kind === "h2h") {
      const g = x.g, opp = g.a === f ? g.b : g.a;
      const pWin = g.a === f ? g.pA : 1 - g.pA;
      const ifW = g.a === f ? x.pa : x.pb, ifL = g.a === f ? x.pb : x.pa;
      const flip = ifL > ifW + 0.005 ? ` <span class="delta down">a loss helps here</span>` : "";
      const L = m.live && m.live.week === g.week ? m.live.teams : null;
      const liveScore = L && L[f] && L[opp] ? ` <span class="tag live">Live ${L[f].base.toFixed(1)}–${L[opp].base.toFixed(1)}</span>` : "";
      return `<li><span class="wk">Wk ${g.week}</span><span class="tag">H2H</span> vs ${esc(m.teams[opp].name)}${liveScore} <span class="muted">(${pct(pWin, 0)} to win)</span>
        <span class="split">Win → <b>${pct(ifW)}</b> · Lose → <b>${pct(ifL)}</b>${flip}</span></li>`;
    }
    const flip = x.pb > x.pa + 0.005 ? ` <span class="delta down">missing it helps here</span>` : "";
    return `<li><span class="wk">Wk ${x.week}</span><span class="tag med">Median</span> top half of scorers <span class="muted">(${pct(x.pA, 0)} likely)</span>
      <span class="split">Top half → <b>${pct(x.pa)}</b> · Bottom half → <b>${pct(x.pb)}</b>${flip}</span></li>`;
  };
  const rootLine = (x) => {
    const what = x.kind === "h2h"
      ? (() => { const better = x.aBetter ? x.g.a : x.g.b, worse = x.aBetter ? x.g.b : x.g.a;
          return `<span class="tag">H2H</span> Root for <b>${esc(m.teams[better].name)}</b> over ${esc(m.teams[worse].name)}`; })()
      : `<span class="tag med">Median</span> Root for <b>${esc(m.teams[x.md.team].name)}</b> to ${x.aBetter ? "finish in the top half" : "finish in the bottom half"}`;
    const key = `${x.kind === "h2h" ? x.g.key : x.md.key}|${target}`;
    const open = state.expanded.has(key);
    return `<li class="root-item">
      <button class="why-btn" type="button" data-why="${esc(key)}" aria-expanded="${open}" aria-label="Why root for this?">${open ? "−" : "+"}</button>
      <span class="wk">Wk ${x.week}</span>${what} <span class="muted">(${pct(x.pBetter, 0)} likely)</span>
      <span class="split">${pct(x.hi)} vs ${pct(x.lo)} <span class="delta up">${pts(x.impact)}</span></span>
      <div class="why" ${open ? "" : "hidden"}>${whyText(x, m, target, tLabel)}</div></li>`;
  };

  const T = m.teams.length;
  const R = parseTarget(target, m);
  const mode = target === "playoff" || target === "bye" ? target
    : target.startsWith("eq:") ? "eq" : target.startsWith("le:") ? "le" : "range";
  const opt = (v, l, sel) => `<option value="${v}" ${sel ? "selected" : ""}>${l}</option>`;
  const seedOpts = (sel, from = 1) => Array.from({ length: T - from + 1 }, (_, k) => k + from)
    .map((n) => opt(n, `${ord(n)}${n === m.playoffTeams ? " (last playoff spot)" : ""}`, n === sel)).join("");
  const seedPart = mode === "eq" || mode === "le"
    ? `<label>Seed<select id="targetSeed">${seedOpts(mode === "eq" ? R.lo : R.hi)}</select></label>`
    : mode === "range"
      ? `<label>From<select id="targetSeed">${seedOpts(R.lo)}</select></label><label>To<select id="targetSeedTo">${seedOpts(R.hi, R.lo)}</select></label>`
      : "";
  const targetSelect = `<div class="target-pick">
    <label>Rooting for<select id="targetMode">
      ${opt("playoff", "Make the playoffs", mode === "playoff")}
      ${m.byes ? opt("bye", `First-round bye (top ${m.byes})`, mode === "bye") : ""}
      ${opt("eq", "Exact seed", mode === "eq")}
      ${opt("le", "Seed or better", mode === "le")}
      ${opt("range", "Seed range", mode === "range")}
    </select></label>${seedPart}</div>`;
  const isMilestone = target === "playoff" || target === "bye" || target === "eq:1" || (R.lo === 1 && R.hi === m.byes);

  const stat = (label, value, extra = "") => `<div class="stat"><div class="stat-label">${label}</div><div class="stat-value">${value}</div>${extra}</div>`;
  card.innerHTML = `
    <div class="focus-head">${avatar(t, "lg")}<div><h2>${esc(t.name)}</h2>
      <p class="sub">${record(t)} · ${t.pf.toFixed(1)} PF · currently ${ord(curRank)}</p></div></div>
    <div class="stats">
      ${stat("Make playoffs", pct(tr.playoff), delta("playoff"))}
      ${tr.bye != null ? stat("First-round bye", pct(tr.bye), delta("bye")) : ""}
      ${stat("#1 seed", pct(tr.top), delta("top"))}
      ${stat("Avg finish", tr.avgSeed.toFixed(1))}
      ${stat("Projected wins", tr.projWins.toFixed(1))}
    </div>
    <div class="target-row">${targetSelect}
      ${isMilestone ? "" : `<div class="stat target-stat"><div class="stat-label">Chance of ${esc(tLabel)}</div><div class="stat-value">${pct(tNow)}</div>${tDelta}</div>`}
    </div>
    ${own.length ? `<div class="guide"><h3>Your games</h3><ul>${own.map(ownLine).join("")}</ul></div>` : ""}
    <div class="guide"><h3>Rooting guide · ${esc(tLabel)}</h3>${root.length ? `<ul>${root.map(rootLine).join("")}</ul>` : `<p class="muted">No other result moves your odds of ${esc(tLabel)} by more than half a point.</p>`}
      ${root.length && quiet ? `<p class="muted small">${quiet} other result${quiet > 1 ? "s" : ""} barely matter (under 0.5 pp).</p>` : ""}
      ${rareCount ? `<p class="muted small">${rareCount} result${rareCount > 1 ? "s are" : " is"} left out because ${rareCount > 1 ? "they're" : "it's"} nearly certain one way or the other (one side came up in fewer than ${MIN_SIMS} of ${r.sims.toLocaleString()} simulated seasons, too few to measure the swing reliably).</p>` : ""}
      <p class="muted small">Each line shows your chance of ${esc(tLabel)} if that result happens vs. if it doesn't${m.median ? ". Median rows are about a team's score vs. the whole league that week, separate from its head-to-head game" : ""}. Lock H2H results on the schedule below to build a full scenario.</p>
    </div>
  `;
}

function renderOutcomes(m, r) {
  const card = $("outcomesCard");
  const f = state.focus, target = state.target;
  const tLabel = targetLabel(target, m);
  const P = m.playoffTeams;
  const parts = [];

  if (f != null && r.focusRecord.length) {
    const rows = [...r.focusRecord].sort((a, b) => b.wins - a.wins);
    const maxP = Math.max(...rows.map((x) => x.p));
    parts.push(`<div class="outcome-block"><h3>Your remaining record${m.median ? " (H2H + median)" : ""}</h3>
      <table class="mini"><thead><tr><th class="l">Record</th><th class="l">How likely</th><th>Chance of ${esc(tLabel)}</th></tr></thead><tbody>
      ${rows.map((x) => `<tr class="${x.p === maxP ? "likely" : ""}">
        <td class="l">${x.wins}–${x.losses}${x.p === maxP ? ` <span class="tag">most likely</span>` : ""}</td>
        <td class="l"><span class="pbar"><span style="width:${((x.p / maxP) * 100).toFixed(1)}%"></span></span>${pct(x.p)}</td>
        <td><b>${pct(targetProb(x.dist, target, m))}</b></td></tr>`).join("")}
      </tbody></table></div>`);
  }

  const seedOf = (s) => s.teams.indexOf(f) + 1; // 0 = missed the playoffs
  const TR = parseTarget(target, m);
  const canFilter = f != null && TR && TR.hi <= P; // seedings only record the top P
  const hits = (s) => { const k = seedOf(s); return k >= TR.lo && k <= TR.hi; };
  const list = (canFilter ? r.topSeedings.filter(hits) : r.topSeedings).slice(0, 5);
  const tP = canFilter ? targetProb(r.teams[f].dist, target, m) : null;
  const chips = (teamsList, numbered) => teamsList.map((i, k) =>
    `<span class="chip ${i === f ? "me" : ""}">${numbered ? `<b>${k + 1}</b>` : ""}${esc(m.teams[i].name)}</span>`).join("");
  // plain-English condition, e.g. "you make the playoffs" / "you finish 4th"
  const when = (() => {
    if (target === "playoff") return "you make the playoffs";
    if (target === "bye") return "you get a bye";
    if (TR.lo === TR.hi) return `you finish ${ord(TR.lo)}`;
    if (TR.lo === 1) return `you finish ${ord(TR.hi)} or better`;
    return `you finish ${ord(TR.lo)}–${ord(TR.hi)}`;
  })();
  const yourSpot = (s) => { const k = seedOf(s); return k ? `You're the <b>${ord(k)}</b> seed` : "You miss the playoffs"; };
  parts.push(`<div class="outcome-block">
    <h3>${canFilter ? `Most common final top ${P} when ${esc(when)}` : `Most common final top ${P}`}</h3>
    <p class="muted small explain">Each row is one exact finishing order for seeds 1–${P}${canFilter ? `, taken from only the simulated seasons where ${esc(when)}` : ""}.</p>
    ${list.length ? `<ol class="seedings">${list.map((s) => `<li>
      ${f != null ? `<div class="spot">${yourSpot(s)}</div>` : ""}
      <div class="seedline">${chips(s.teams, true)}</div>
      <div class="muted small">${tP ? `<b>${pct(s.p / tP)}</b> of the seasons where ${esc(when)} · ` : ""}${pct(s.p)} of all seasons</div></li>`).join("")}</ol>`
      : `<p class="muted">In no simulated season does ${esc(when.replace(/^you /, "your team "))}.</p>`}
    ${r.topSeedings[0] && r.topSeedings[0].p < 0.2
      ? `<p class="muted small">Exact orders are hard to call: ${r.distinctSeedings.toLocaleString()} different ones came up in ${r.sims.toLocaleString()} simulated seasons.</p>` : ""}
    <h3 class="sub-h">Most common playoff teams, in any order</h3>
    <p class="muted small explain">Which ${P} teams get in, ignoring seeding. This is much easier to predict than the exact order.</p>
    <ol class="seedings">${r.topFields.slice(0, 3).map((s) => {
      const ordered = [...s.teams].sort((a, b) => r.teams[a].avgSeed - r.teams[b].avgSeed);
      return `<li><div class="seedline">${chips(ordered, false)}</div><div class="muted small">${pct(s.p)} of all seasons</div></li>`;
    }).join("")}</ol>
  </div>`);

  card.hidden = false;
  card.innerHTML = `<div class="card-head"><h2>Most likely outcomes</h2>
    <p class="hint">How the rest of the season most often plays out in the simulations${f != null ? `, and how each path affects your chance of ${esc(tLabel)}` : ""}.</p></div>
    <div class="outcomes">${parts.join("")}</div>`;
}

function validTarget(t, m) {
  return parseTarget(t, m) != null;
}

// Plain-English "why" for a rooting-guide row, built from the simulation's
// "does this team finish ahead of you?" numbers under each outcome.
function whyText(x, m, target, tLabel) {
  const f = state.focus, me = m.teams[f];
  const name = (i) => `<b>${esc(m.teams[i].name)}</b>`;
  const W = (t) => t.wins + t.ties / 2;
  const rel = (i) => {
    const t = m.teams[i], d = W(t) - W(me);
    if (!d) return `${record(t)}, tied with you`;
    const n = Math.abs(d);
    return `${record(t)}, ${n} game${n === 1 ? "" : "s"} ${d > 0 ? "ahead of" : "behind"} you`;
  };
  const R = parseTarget(target, m);
  const exactish = R && R.lo > 1; // targets where some teams need to stay ahead of you
  const out = [];
  let effects; // [{ i, yes, no }] = P(team finishes ahead of you | rooted outcome / other outcome)

  if (x.kind === "h2h") {
    const g = x.g, win = x.aBetter ? g.a : g.b, lose = x.aBetter ? g.b : g.a;
    const rooted = x.aBetter ? g.aheadIfA : g.aheadIfB, other = x.aBetter ? g.aheadIfB : g.aheadIfA;
    const side = (i) => (i === g.a ? 0 : 1);
    effects = [win, lose].map((i) => ({ i, yes: rooted[side(i)], no: other[side(i)] }));
    out.push(`<p>${name(win)} (${rel(win)}) plays ${name(lose)} (${rel(lose)}).</p>`);
  } else {
    const i = x.md.team, top = x.aBetter;
    effects = [{ i, yes: top ? x.md.aheadIfTop : x.md.aheadIfBottom, no: top ? x.md.aheadIfBottom : x.md.aheadIfTop }];
    out.push(`<p>${name(i)} (${rel(i)}). Each week the top half of scorers get an extra win from the median game.
      ${top
        ? `A top-half week gives them that win, and also takes one of the ${Math.floor(m.teams.length / 2)} top-half spots away from the other teams around you.`
        : `A bottom-half week means they miss it, which is like an extra loss in the standings.`}</p>`);
  }

  const L = m.live && m.live.week === x.week ? m.live.teams : null;
  if (L) {
    const now = effects.map((e) => L[e.i] && `${name(e.i)} has ${L[e.i].base.toFixed(1)} so far with ${L[e.i].left + L[e.i].playing || "no"} starter${L[e.i].left + L[e.i].playing === 1 ? "" : "s"} to go`).filter(Boolean);
    if (now.length) out.push(`<p><span class="tag live">Live</span> ${now.join("; ")}. That's why this result is ${pct(x.pBetter, 0)} likely.</p>`);
  }
  // Your own median game that week: does this result change how often you finish in the top half?
  const own = x.kind === "h2h"
    ? { yes: x.aBetter ? x.g.focusTopIfA : x.g.focusTopIfB, no: x.aBetter ? x.g.focusTopIfB : x.g.focusTopIfA }
    : { yes: x.aBetter ? x.md.focusTopIfTop : x.md.focusTopIfBottom, no: x.aBetter ? x.md.focusTopIfBottom : x.md.focusTopIfTop };
  const ownD = own.yes != null && own.no != null ? own.yes - own.no : null;

  const rows = effects.filter((e) => e.yes != null && e.no != null).map((e) => {
    const d = e.yes - e.no;
    const verdict = Math.abs(d) < 0.01 ? `<span class="muted">barely changes</span>`
      : `<span class="delta ${d < 0 ? "up" : "down"}">${d < 0 ? "less" : "more"} likely to finish ahead of you</span>`;
    return `<li>${name(e.i)} finishes ahead of you in <b>${pct(e.yes)}</b> of seasons with this result vs <b>${pct(e.no)}</b> if it goes the other way. ${verdict}</li>`;
  });
  if (ownD != null) {
    rows.push(`<li><b>You</b> get the median win in Week ${x.week} in <b>${pct(own.yes)}</b> of seasons with this result vs <b>${pct(own.no)}</b> if it goes the other way. ${
      Math.abs(ownD) < 0.01 ? `<span class="muted">barely changes</span>` : `<span class="delta ${ownD > 0 ? "up" : "down"}">${ownD > 0 ? "more" : "less"} likely</span>`}</li>`);
  }
  if (rows.length) out.push(`<ul class="why-list">${rows.join("")}</ul>`);

  const main = effects.filter((e) => e.yes != null && e.no != null)
    .sort((a, b) => Math.abs(b.yes - b.no) - Math.abs(a.yes - a.no))[0];
  const mainD = main ? Math.abs(main.yes - main.no) : 0;
  if (ownD != null && ownD >= 0.01 && ownD >= mainD) {
    out.push(`<p><b>In short:</b> it's mostly about <b>your own median game</b>. ${x.kind === "med" && !x.aBetter
      ? `Exactly ${Math.floor(m.teams.length / 2)} teams get a median win each week, so when ${name(x.md.team)} misses the top half, one of those spots opens up. You're close enough to the line this week to pick it up often (${pct(own.no)} → ${pct(own.yes)}). Your rivals can pick it up too, but they split that benefit, while for you it's a whole extra win.`
      : x.kind === "med"
        ? `This result changes how much room is left in the top half this week, which moves your own chance of a median win (${pct(own.no)} → ${pct(own.yes)}).`
        : `The team that loses this game usually had a low score, which makes the top-half line a little easier for you to clear (${pct(own.no)} → ${pct(own.yes)}).`}${
      main && mainD < 0.01 ? ` ${name(main.i)} finishing ahead of you barely changes either way.` : ""}</p>`);
  } else if (main && mainD >= 0.01) {
    const keepsBehind = main.yes < main.no;
    out.push(`<p><b>In short:</b> it's mostly about ${name(main.i)}. This result makes them ${keepsBehind ? "less" : "more"} likely to finish ahead of you${
      !keepsBehind && exactish ? `, and for ${esc(tLabel)} you need some teams to stay ahead of you, not just behind` : ""}.</p>`);
  } else {
    out.push(`<p><b>In short:</b> neither team's spot relative to yours moves much. The effect comes from how this result reshuffles the other teams near you${x.kind === "med" ? " (the median win goes to someone else instead)" : ""}.</p>`);
  }
  out.push(`<p class="muted">Net: your chance of ${esc(tLabel)} is ${pct(x.hi)} with this result vs ${pct(x.lo)} without it. It happens in ${pct(x.pBetter, 0)} of simulated seasons.</p>`);
  return out.join("");
}

function currentOrder(m) {
  return m.teams.map((_, i) => i).sort((x, y) => {
    const a = m.teams[x], b = m.teams[y];
    return b.wins + b.ties / 2 - (a.wins + a.ties / 2) || b.pf - a.pf;
  });
}

function heatCell(p, teamName, place, cut) {
  const a = p <= 0 ? 0 : 0.08 + 0.92 * Math.pow(p, 0.6);
  const strong = a > 0.55;
  // Never round to a certainty that isn't one: 99.7% shows ">99", 0.3% shows "<1".
  const label = p === 1 ? "100" : p > 0.99 ? ">99" : p >= 0.01 ? String(Math.round(p * 100)) : p > 0 ? "<1" : "";
  return `<td class="heat ${place === cut ? "cut" : ""}" style="--a:${a.toFixed(3)}" data-tip="${esc(teamName)} finishes ${ord(place)}: ${pct(p)}"><span class="${strong ? "on-strong" : ""}">${label}</span></td>`;
}

function renderStandings(m, r, b) {
  const order = currentOrder(m);
  const T = m.teams.length;
  const head = `<thead><tr>
    <th class="l">#</th><th class="l">Team</th><th>Record</th><th>PF</th><th data-tip="Average wins at end of regular season">Proj W</th>
    <th>Playoffs</th>${m.byes ? "<th>Bye</th>" : ""}<th>#1 seed</th>
    ${Array.from({ length: T }, (_, k) => `<th class="seedh ${k + 1 === m.playoffTeams ? "cut" : ""}">${k + 1}</th>`).join("")}
  </tr></thead>`;
  const rows = order.map((i, rank) => {
    const t = m.teams[i], tr = r.teams[i], br = b && b.teams[i];
    const d = br ? tr.playoff - br.playoff : 0;
    const dTag = br && Math.abs(d) >= 0.005 ? `<span class="delta ${d > 0 ? "up" : "down"}">${d > 0 ? "▲" : "▼"}${Math.abs(d * 100).toFixed(0)}</span>` : "";
    return `<tr class="${i === state.focus ? "me" : ""} ${rank + 1 === m.playoffTeams ? "cutrow" : ""}">
      <td class="l rank">${rank + 1}</td>
      <td class="l team">${avatar(t)}<span><span class="tname">${esc(t.name)}</span><span class="owner">${esc(t.owner)}</span></span></td>
      <td>${record(t)}</td><td>${t.pf.toFixed(1)}</td><td>${tr.projWins.toFixed(1)}</td>
      <td class="big">${pct(tr.playoff)} ${dTag}</td>
      ${m.byes ? `<td>${pct(tr.bye)}</td>` : ""}
      <td>${pct(tr.top)}</td>
      ${tr.dist.map((p, k) => heatCell(p, t.name, k + 1, m.playoffTeams)).join("")}
    </tr>`;
  }).join("");
  $("standings").innerHTML = head + `<tbody>${rows}</tbody>`;
}

function renderSchedule(m, r) {
  if (!m.remaining.length) {
    $("schedule").innerHTML = `<p class="muted">The regular season is over — these are the final seeds.</p>`;
    return;
  }
  const byWeek = new Map();
  r.games.forEach((g) => { if (!byWeek.has(g.week)) byWeek.set(g.week, []); byWeek.get(g.week).push(g); });
  $("schedule").innerHTML = [...byWeek.entries()].map(([w, games]) => `
    <div class="week"><h3>Week ${w}${m.live && m.live.week === w ? ` <span class="tag live">Live</span>` : ""}</h3>
      ${games.map((g) => {
        const side = (i, p) => {
          const t = m.teams[i];
          const locked = g.locked === i, lost = g.locked != null && g.locked !== i;
          const L = m.live && m.live.week === g.week && m.live.teams[i];
          const toGo = L ? L.left + L.playing : 0;
          const liveBit = L ? `<span class="live-pts" data-tip="${L.base.toFixed(2)} pts so far · ${L.left} starter${L.left === 1 ? "" : "s"} yet to play${L.playing ? `, ${L.playing} playing now` : ""} · projected ${(L.base + L.remMu).toFixed(1)}">${L.base.toFixed(1)}<small>${toGo ? `${toGo} to go` : "done"}</small></span>` : "";
          return `<button class="side ${locked ? "locked" : ""} ${lost ? "lost" : ""} ${i === state.focus ? "me" : ""}"
            data-game="${g.key}" data-team="${i}" aria-pressed="${locked}"
            data-tip="${locked ? "Locked win — tap to clear" : `Lock a ${esc(t.name)} win`}">
            ${avatar(t, "sm")}<span class="tname">${esc(t.name)}</span>${liveBit}<span class="wp">${locked ? "W ✓" : pct(p, 0)}</span></button>`;
        };
        return `<div class="game">
          ${side(g.a, g.pA)}
          <div class="bar" aria-hidden="true"><span style="width:${(g.pA * 100).toFixed(1)}%"></span></div>
          ${side(g.b, 1 - g.pA)}
        </div>`;
      }).join("")}
    </div>`).join("");
}

function setupTooltips() {
  const tip = $("tip");
  document.addEventListener("pointerover", (e) => {
    const el = e.target.closest("[data-tip]");
    if (!el) { tip.hidden = true; return; }
    tip.textContent = el.dataset.tip;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const tw = tip.offsetWidth;
    tip.style.left = Math.min(window.innerWidth - tw - 8, Math.max(8, r.left + r.width / 2 - tw / 2)) + "px";
    tip.style.top = r.top - tip.offsetHeight - 6 + window.scrollY + "px";
  });
  document.addEventListener("scroll", () => (tip.hidden = true), { passive: true });
}

function setStatus(s) { $("status").textContent = s; }
function showError(msg) {
  const el = $("error");
  el.hidden = !msg;
  el.textContent = msg || "";
}

init();
