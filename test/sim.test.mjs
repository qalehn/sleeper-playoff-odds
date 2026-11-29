import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildModel, simulate, rankTeams, targetProb, parseTarget, targetLabel } from "../js/sim.js";

const data = JSON.parse(fs.readFileSync(new URL("./fixture.json", import.meta.url)));

test("model reads league structure", () => {
  const m = buildModel(data);
  assert.equal(m.teams.length, 14);
  assert.equal(m.playoffTeams, 6);
  assert.equal(m.byes, 2);
  assert.equal(m.median, true);
  assert.deepEqual(m.remaining.map((w) => w.week), [12, 13, 14]);
  m.remaining.forEach((w) => assert.equal(w.games.length, 7));
  assert.ok(m.teams.every((t) => t.sd > 0 && t.mu > 0));
});

test("probabilities are coherent", () => {
  const m = buildModel(data);
  const r = simulate(m, { sims: 20000 });
  const totalPlayoff = r.teams.reduce((a, t) => a + t.playoff, 0);
  assert.ok(Math.abs(totalPlayoff - 6) < 1e-9, "playoff odds sum to 6");
  const totalBye = r.teams.reduce((a, t) => a + t.bye, 0);
  assert.ok(Math.abs(totalBye - 2) < 1e-9, "bye odds sum to 2");
  r.teams.forEach((t) => assert.ok(Math.abs(t.dist.reduce((a, b) => a + b, 0) - 1) < 1e-9));
  // each place filled exactly once per sim
  for (let p = 0; p < 14; p++) assert.ok(Math.abs(r.teams.reduce((a, t) => a + t.dist[p], 0) - 1) < 1e-9);
  // 6 games left (3 H2H + 3 median): wins gained per team between 0 and 6, league total = 3*(7+7)=42
  const base = m.teams.reduce((a, t) => a + t.wins, 0);
  const proj = r.teams.reduce((a, t) => a + t.projWins, 0);
  assert.ok(Math.abs(proj - base - 42) < 1e-6);
  // 21-1 team should be near-certain; 1-21 team out
  const byRid = (rid) => r.teams.find((t) => t.rid === rid);
  assert.ok(byRid(7).playoff > 0.99);
  assert.ok(byRid(9).playoff < 0.01);
});

test("locking a win raises that team's odds", () => {
  const m = buildModel(data);
  const me = m.teams.findIndex((t) => t.rid === 4);
  const myGames = m.remaining.flatMap((w) => w.games).filter((g) => g.a === me || g.b === me);
  const locks = Object.fromEntries(myGames.map((g) => [g.key, me]));
  const base = simulate(m, { sims: 20000, focus: me });
  const won = simulate(m, { sims: 20000, focus: me, locks });
  assert.ok(won.teams[me].playoff >= base.teams[me].playoff);
  won.games.filter((g) => locks[g.key] != null).forEach((g) => assert.equal(g.a === me ? g.pA : 1 - g.pA, 1));
  // conditional odds for own game: winning should be better than losing
  const g = base.games.find((x) => x.a === me || x.b === me);
  const ifW = g.a === me ? g.focusIfA : g.focusIfB, ifL = g.a === me ? g.focusIfB : g.focusIfA;
  assert.ok(ifW > ifL);
});

test("tiebreak is wins then points for", () => {
  const teams = [{ division: 0 }, { division: 0 }, { division: 0 }];
  assert.deepEqual(rankTeams([5, 5, 6], [900, 950, 800], teams, 0), [2, 1, 0]);
});

test("completed season has no remaining games", () => {
  const done = structuredClone(data);
  done.league.status = "complete";
  const m = buildModel(done);
  assert.equal(m.remaining.length, 0);
  const r = simulate(m, { sims: 10 });
  r.teams.forEach((t) => assert.ok(t.playoff === 0 || t.playoff === 1));
});

test("seed targets: conditional distributions are consistent", () => {
  const m = buildModel(data);
  const me = m.teams.findIndex((t) => t.rid === 4);
  const r = simulate(m, { sims: 20000, focus: me });
  const mine = r.teams[me];
  assert.equal(targetProb(mine.dist, "playoff", m), mine.playoff);
  assert.equal(targetProb(mine.dist, "eq:1", m), mine.top);
  assert.ok(Math.abs(targetProb(mine.dist, "le:2", m) - mine.bye) < 1e-12);
  for (const g of r.games) {
    // each conditional dist sums to 1, and mixing them by P(outcome) recovers the overall odds
    const pA = g.pA;
    for (const d of [g.focusDistIfA, g.focusDistIfB]) if (d) assert.ok(Math.abs(d.reduce((a, b) => a + b, 0) - 1) < 1e-9);
    if (g.focusDistIfA && g.focusDistIfB) {
      const mixed = pA * targetProb(g.focusDistIfA, "eq:4", m) + (1 - pA) * targetProb(g.focusDistIfB, "eq:4", m);
      assert.ok(Math.abs(mixed - mine.dist[3]) < 1e-9);
      assert.ok(Math.abs(targetProb(g.focusDistIfA, "playoff", m) - g.focusIfA) < 1e-9);
    }
  }
});

test("median outcomes and record paths are consistent", () => {
  const m = buildModel(data);
  const me = m.teams.findIndex((t) => t.rid === 4);
  const r = simulate(m, { sims: 20000, focus: me });
  const mine = r.teams[me];
  // 3 weeks x 14 teams of median results; exactly 7 of 14 finish top half each week
  assert.equal(r.medians.length, 42);
  for (const w of [12, 13, 14]) {
    const s = r.medians.filter((x) => x.week === w).reduce((a, x) => a + x.pTop, 0);
    assert.ok(Math.abs(s - 7) < 1e-9);
  }
  for (const md of r.medians) {
    if (!md.focusDistIfTop || !md.focusDistIfBottom) continue;
    const mixed = md.pTop * targetProb(md.focusDistIfTop, "eq:4", m) + (1 - md.pTop) * targetProb(md.focusDistIfBottom, "eq:4", m);
    assert.ok(Math.abs(mixed - mine.dist[3]) < 1e-9);
  }
  // own remaining record: 6 games (3 H2H + 3 median), probabilities sum to 1, expected gain matches projWins
  assert.ok(r.focusRecord.every((x) => x.wins + x.losses === 6));
  assert.ok(Math.abs(r.focusRecord.reduce((a, x) => a + x.p, 0) - 1) < 1e-9);
  const gain = r.focusRecord.reduce((a, x) => a + x.p * x.wins, 0);
  assert.ok(Math.abs(m.teams[me].wins + gain - mine.projWins) < 1e-9);
  // seedings: sorted, and each seeding's frequency is <= the field's
  assert.ok(r.topSeedings[0].p >= r.topSeedings[1].p);
  assert.ok(r.topFields[0].p >= r.topSeedings[0].p);
});

const liveData = JSON.parse(fs.readFileSync(new URL("./fixture-live.json", import.meta.url)));

test("live week: banked points + projections for starters left", () => {
  const m = buildModel(liveData);
  assert.ok(m.live && m.live.week === 12 && m.live.source === "projections");
  const i4 = m.teams.findIndex((t) => t.rid === 4), i8 = m.teams.findIndex((t) => t.rid === 8);
  const L4 = m.live.teams[i4], L8 = m.live.teams[i8];
  assert.ok(Math.abs(L4.base - 94.9) < 0.05);
  assert.equal(L4.done, 4); assert.equal(L4.left, 3);
  assert.ok(Math.abs(L4.remMu - 33) < 1e-9);  // 3 starters × 11 half-PPR proj
  assert.equal(L8.left, 5);
  // roster 4 (94.9, 3 left) vs roster 8 (18.0, 5 left): roster 4 should be a heavy favorite
  const r = simulate(m, { sims: 20000, focus: i4 });
  const g = r.games.find((x) => x.week === 12 && (x.a === i4 || x.b === i4));
  const p4 = g.a === i4 ? g.pA : 1 - g.pA;
  assert.ok(p4 > 0.95, `expected >95%, got ${p4}`);
  // a team can't finish below the points it has banked
  const med = r.medians.find((x) => x.week === 12 && x.team === i4);
  assert.ok(med.pTop > 0.9);
});

test("live week: falls back when schedule/projections are missing", () => {
  const d = structuredClone(liveData);
  d.live = { week: 12, schedule: null, projections: null, error: "blocked" };
  const m = buildModel(d);
  assert.equal(m.live.source, "fallback");
  const i4 = m.teams.findIndex((t) => t.rid === 4);
  assert.equal(m.live.teams[i4].done, 4); // starters with points count as played
  assert.ok(m.live.teams[i4].remMu > 0);
});

test("no live data keeps the old behavior", () => {
  const m = buildModel(data);
  assert.equal(m.live, null);
});

test("seed ranges", () => {
  const m = buildModel(data);
  assert.deepEqual(parseTarget("le:4", m), { lo: 1, hi: 4 });
  assert.deepEqual(parseTarget("range:4-6", m), { lo: 4, hi: 6 });
  assert.equal(parseTarget("range:6-4", m), null);
  assert.equal(parseTarget("range:1-15", m), null);
  assert.equal(targetLabel("range:4-6", m), "a 4th–6th seed");
  assert.equal(targetLabel("le:4", m), "the 4th seed or better");
  const dist = [0.1, 0.1, 0.1, 0.2, 0.2, 0.1, 0.1, 0.1, 0, 0, 0, 0, 0, 0];
  assert.ok(Math.abs(targetProb(dist, "range:4-6", m) - 0.5) < 1e-12);
  assert.ok(Math.abs(targetProb(dist, "le:4", m) - 0.5) < 1e-12);
  assert.ok(Math.abs(targetProb(dist, "range:1-6", m) - targetProb(dist, "playoff", m)) < 1e-12);
});

test("'finishes ahead of you' numbers behave sensibly", () => {
  const m = buildModel(data);
  const me = m.teams.findIndex((t) => t.rid === 4);
  const r = simulate(m, { sims: 20000, focus: me });
  for (const g of r.games) {
    if (!g.aheadIfA || !g.aheadIfB) continue;
    [...g.aheadIfA, ...g.aheadIfB].forEach((p) => assert.ok(p >= 0 && p <= 1));
    if (g.a === me || g.b === me) continue;
    // winning can only help a team's chance of finishing ahead of you (small tolerance for noise)
    assert.ok(g.aheadIfA[0] >= g.aheadIfB[0] - 0.02, `team a in ${g.key}`);
    assert.ok(g.aheadIfB[1] >= g.aheadIfA[1] - 0.02, `team b in ${g.key}`);
  }
  for (const md of r.medians) {
    if (md.team === me || md.aheadIfTop == null || md.aheadIfBottom == null) continue;
    assert.ok(md.aheadIfTop >= md.aheadIfBottom - 0.02, md.key);
  }
});

test("another team missing the median helps your own median chances", () => {
  const m = buildModel(data);
  const me = m.teams.findIndex((t) => t.rid === 4);
  const r = simulate(m, { sims: 20000, focus: me });
  for (const md of r.medians) {
    if (md.team === me || md.focusTopIfTop == null || md.focusTopIfBottom == null) continue;
    // 7 spots, 13 other teams: one fewer competitor in the top half can only help you
    assert.ok(md.focusTopIfBottom >= md.focusTopIfTop - 0.02, md.key);
  }
});
