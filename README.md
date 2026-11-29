# Sleeper Playoff Odds

Monte Carlo playoff and seed odds for a Sleeper fantasy football league. It's a static site with one small Vercel Function and no build step.

**Features**
- Playoff %, bye %, #1-seed %, and the full seed distribution (heatmap) for every team
- Handles H2H plus **median** leagues, ties, divisions, and any playoff size
- "Your team" card: odds if you win or lose each remaining game, plus a **rooting guide** for other matchups
- **Seed targets**: root for making the playoffs, a bye, an exact seed (e.g. 4th), "N seed or better", or a seed range (e.g. 4th–6th) (`&target=eq:4`, `le:4`, `range:4-6`, `bye`)
- **Median-aware rooting**: the guide covers H2H games and each team's top-half/bottom-half median result, each with a **+** that explains why (how the result changes which teams finish ahead of you)
- **Live week**: for the week in progress, points already scored are locked in and only starters who haven't played are simulated (Sleeper projections + NFL schedule status), auto-refreshing every 5 min
- **Most likely outcomes**: your remaining-record paths (with target odds for each), the most common seedings that hit your target, and the most likely playoff fields
- **What-ifs**: tap a team on the schedule to lock in a win, and the odds re-run instantly
- Season-average or recent-form scoring model, with 10k to 50k sims
- Any league works, and every link is league-specific: `?league=<id>&team=<roster_id>&target=…`. Your team, target and model are remembered **per league** on your device. A shared link shows exactly what the sender saw without overwriting your own settings.

## Deploy
1. Push this folder to a new GitHub repo (e.g. `sleeper-playoff-odds`).
2. In Vercel, choose **Add New → Project**, import the repo, set Framework Preset to **Other**, then **Deploy**. No build command or env vars are needed.

## Local dev
```bash
npx vercel dev          # serves the site and /api/sleeper
# or a plain static server (the browser calls Sleeper directly):
python3 -m http.server 8000
npm test                # simulation unit tests
```

## Defaults
Edit `DEFAULT_LEAGUE` and `DEFAULT_USERNAME` at the top of `js/app.js`.

## Model
Each team's weekly score is drawn from Normal(μ, σ). Both μ and σ come from its completed weeks and are shrunk toward league norms. The higher scorer wins the H2H game, and in median leagues the top half of scorers each week also get a win. Seeds are ordered by wins, then points for. Locked what-ifs swap the two scores when the locked team would have lost, so points-for stays realistic.

## Files
- `js/sim.js`: the model and simulation (pure, tested)
- `js/sleeper.js`: Sleeper API loader (direct, with fallback to `/api/sleeper`)
- `js/app.js`: UI
- `api/sleeper.js`: read-only, allow-listed Sleeper proxy with edge caching
