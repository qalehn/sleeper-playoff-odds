// Adds a live Week 12 to the fixture, shaped like Sleeper's real data on Nov 28.
import fs from "node:fs";
const fx = JSON.parse(fs.readFileSync(new URL("./fixture.json", import.meta.url)));
// banked points and # of starters done, from the real league on Sat night
const real = {1:[22.7,3],2:[46.3,2],3:[37.64,3],4:[94.9,4],5:[15.84,3],6:[93.2,3],7:[18.1,1],8:[18.02,2],9:[0,0],10:[30.56,3],11:[30.1,2],12:[26.22,2],13:[20.7,4],14:[15.4,1]};
const DONE = ["BUF","KC","DAL","PHI","DET","CHI","PIT","DEN","LAR","GB"];
const TODO = ["ARI","WAS","CIN","NO","CLE","LV","HOU","BAL","IND","NYG","JAX","TEN","MIA","NYJ","MIN","ATL","LAC","NE","SF","SEA","TB","CAR"];
const projections = [];
fx.matchupsByWeek[12] = fx.matchupsByWeek[12].map((m) => {
  const [pts, nDone] = real[m.roster_id];
  const starters = [], sp = [];
  for (let k = 0; k < 7; k++) {
    const pid = `${m.roster_id * 100 + k}`;
    const isDone = k < nDone;
    const team = isDone ? DONE[(m.roster_id + k) % DONE.length] : TODO[(m.roster_id * 3 + k) % TODO.length];
    starters.push(pid);
    sp.push(isDone ? +(pts / nDone).toFixed(2) : 0);
    projections.push({ player_id: pid, team, stats: { pts_half_ppr: 11, pts_ppr: 12, pts_std: 10 } });
  }
  return { ...m, points: pts, starters, starters_points: sp };
});
const schedule = [];
for (let k = 0; k < DONE.length; k += 2) schedule.push({ week: 12, home: DONE[k], away: DONE[k + 1], status: "complete" });
for (let k = 0; k < TODO.length; k += 2) schedule.push({ week: 12, home: TODO[k], away: TODO[k + 1], status: "pre_game" });
fx.league.scoring_settings = { rec: 0.5 };
fx.live = { week: 12, schedule, projections, error: null };
fs.writeFileSync(new URL("./fixture-live.json", import.meta.url), JSON.stringify(fx));
console.log("ok", schedule.length, projections.length);
