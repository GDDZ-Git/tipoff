# Tip-Off: NBA and cricket lineups for Draftstars

A dashboard that builds the **3 best lineups for each Draftstars NBA contest** (and 3 more each time you ask), and explains why every player is in.
Everything runs in your browser: no Python, nothing to install, no server.

## What it takes into account

- Season average, last season's average and recent form (last 5 games, weighted towards the latest)
- **Matchup:** how many fantasy points the opponent gives up to the player's position (guards / forwards / centres) over its last 15 games
- **Home or away**
- **Back-to-backs** and rest
- **Game pace:** fast, high-scoring teams vs slow ones
- **Injured teammates:** players marked O (out) on Draftstars free up minutes, and their teammates are projected higher
- **Starting lineups:** players marked S / ES (starter / expected starter), including bench players promoted into the starting five
- Draftstars' exact scoring: points 1, assists 1.5, rebounds 1.25, steals 2, blocks 2, turnovers −0.5, threes +0.5, double-double +1.5, triple-double +1.5

It works out the rule weights itself each time the page loads, by learning from the last two-plus NBA seasons.
Tested on past games, its projections were about 5% more accurate than season averages (average miss 7.5 points vs 7.85).

## Cricket (BBL)

Paste any Draftstars cricket contest exactly like an NBA one. Tip-Off recognises it from the BAT / BOW positions.

- **Lineup:** 4 batters + 3 bowlers, $100,000 cap, at most 6 from one team. All-rounders ("BAT (BOW)") can fill either.
- **Scoring:** Draftstars' T20 rules: runs, sixes, wickets, maidens, catches, run outs, stumpings; bonuses for 50s/100s, 3/5-wicket hauls, strike rate and economy; duck −10; wides and no-balls −1.
- **What the projection uses:** recent T20 form across the BBL, internationals and the major leagues (IPL, SA20, ILT20, PSL, CPL, Blast and more), where he bats, how many overs he bowls, the strength of the other side's likely XI, the ground, and home advantage.
- **Before the toss** each player's projection is weighted by his chance of making the XI, and includes Draftstars' "The Sub" (a player left out is swapped for the next teammate in the same position at the same or lower price). **After the toss, click Update player list and paste again.** That's when the lineups are most accurate.
- **Teams:** Draftstars shows each player's own team in bold. Paste normally (Ctrl+V) so Tip-Off can read it. Players whose team it had to guess show a "?" in the player table.
- Cricket scores are far more random than NBA ones: in tests on the last two BBL seasons, the model's picks clearly beat random picks and slightly beat simple averages, but expect big night-to-night swings.

**Where the cricket stats come from:** every morning a GitHub Action in this repository (`.github/workflows/cricket-data.yml`) downloads ball-by-ball data from [Cricsheet](https://cricsheet.org) and saves `data/cricket.json`. You can also run it by hand: **Actions → Update cricket stats → Run workflow**. Cricsheet usually adds matches within a day or two.

## Aiming to cash (top 15–20%)

- **Score needed to cash:** type the lowest score that got paid in this kind of contest (from Draftstars' results). Each lineup then shows its **chance to cash**, plus a **likely range** (the middle 80% of outcomes). Once you've logged a few results, Tip-Off fills this in from the cash lines you've recorded.
- Lineups are the highest-projected ones from **safe players only**. Tested on 171 past NBA nights, deliberately picking "steadier" players didn't raise the cash rate, but cost about 2 points on average. The real risk to a cash is a player who doesn't play, and Safe picks handles that.
- The chance-to-cash figures allow for lineups landing about 1.5% below projection on average and scores spreading about 12% wider than predicted (both measured on past NBA nights; cricket gets a wider margin).

## NBL

Copy an NBL contest's lineup page from Draftstars (or upload its Player CSV) the same way as NBA. Tip-Off spots NBL from the GRD / FWD / CTR positions and team codes, and builds either the 7-player format (3 guards, 3 forwards, 1 centre, $100k) or the single-game Captain + 5. The salary cap is read off the page.

NBL uses the same model and pick rules as NBA: Safe picks, injury returns, Minutes down warnings, team strength and the 1v1 plan, with minute thresholds scaled for 40-minute games. Draftstars scores NBL the same way as NBA.

Stats come from the nblR data (github.com/JaseZiv/nblr_data), which updates once a day in season. A GitHub Action (**Update NBL stats**) rebuilds `data/nbl.json` twice a day. The data is usually about a day behind, so the most recent round's games can be missing on game day: the status bar shows how current it is. Tested on 2025-26, the model's average miss was 6.6 points per player, against 6.9 for season averages and 7.0 for last-5 averages.

## Team strength

The NBA model also looks at who should win. From each team's last 15 results it works out an expected winning margin (with 1.5 points for home court) and each team's share of the expected scoring. Players on the stronger team get a small boost, and big mismatches allow for starters sitting late in a blowout. Tested on the 2025-26 season and this season so far, it removed most of the model's tendency to underrate favourites (from about +0.9 points per player to +0.3) and, where it changed a single-game lineup, the new lineup outscored the old one 59% of the time. It's a small effect: it changes about one lineup in eight. For single games the contest header shows who recent results say should win.

## Pre-entry check

Every lineup card has a **Pre-entry check** that lists anything worth a second look before you enter. It doesn't change any picks.

- **Problems (red):** an injury tag; a player who isn't a safe pick (let back in by hand, or Safe picks off); a player in his first 3 games back from injury, or about to play his first; a captain or core player with short minutes; last night's games missing from the stats.
- **Things to check (amber):** a core player or captain who missed one of his team's last 5 games (often rest); 4-6 games back from injury; anyone under 20 minutes a game (17 NBL); Minutes down; no starting lineups on Draftstars yet; an NBL single-game cap that wasn't in your paste.
- **Passed (grey ticks):** what was checked and came out fine.

## Core players: 25+ minutes

Players priced above the average lineup slot (for example $11,111 on a 9-player $100k night) count as core picks. With **Core players 25+ min** on, a core player is only used if he played every one of his team's last 5 games, averaged 25+ minutes (21 for 40-minute NBL games), had no game under 20 minutes (17 NBL) in his last 3, has no Minutes down warning, and isn't in his first 5 games back from a layoff. Cheaper players only need to pass the normal Safe picks rules.

It's on by default for NBA full nights and NBL 7-player contests. Tested on 2025-26 and this season, it halved how often a core player played under 20 minutes (3.1% to 1.6% last season, 1.6% to 0% this season) with lineup scores about the same (+1 point). In single games it's off by default and shows an orange **Minutes not locked in** note instead: there it cost about 8 points a lineup in NBA (2 in NBL), and the new lineup won only 15-36% of the time, because it mostly removed stars after one short night. You can turn it on per contest.

## Coming back from injury

Players who were injured or inactive are often missing from the box scores entirely, so Tip-Off now counts those team games as missed. **Safe picks** leaves out anyone in his first three games back after missing four or more in a row, even if Draftstars has him starting: tested on 2025-26 and this season, regulars in that spot played under 15 minutes twice as often (15% vs 7%) and fell 15+ points short of projection 18% of the time vs 11%.

## Injured teammates

When a player's teammates are out, he usually gets more minutes and shots. Tip-Off learns how much from past games, and it now also counts teammates who were left out of the box score (usually injured), not just those listed as did-not-play. That made projections more accurate (average miss down from 7.51 to 7.45 points last season, 7.23 to 7.20 this season) and removed a tendency to underrate players whose teammates were out.

## Minutes down

Players whose last game, or last two, were well below their usual minutes get a **Minutes down** warning on their lineup card, in the player table and in their rundown, with the opponent and final margin of those games so you can tell a blowout from a real role change. The warning doesn't change projections or picks: tested on the 2025-26 season and this season, these players scored a little below projection on average, but leaving them out or marking them down picked worse lineups because most bounce back. If you know a player's role has shrunk, tick Leave out and rebuild.

## 1v1 (head-to-head) chance

Each lineup also shows its chance of beating a single opponent. **Typical 1v1 opponent** starts as a cautious estimate a little below the cash line. Once you've logged 1v1s, with the opponent's score entered as the line to beat, it switches to your real opponents' median. The calculation allows for both of you sharing players (most in single games). You need about 53% to break even, because Draftstars pays $3.80 on a $2 1v1.

**1v1 plan:** above the lineups, enter how many 1v1s you want to play and the stake. Tip-Off ranks the lineups by 1v1 chance and splits your entries between those at 60% or better, giving more to the stronger ones. When two or more lineups qualify, none gets more than half the entries, so one player sitting out can't sink the whole night. It also shows the expected wins and profit, and the most you'd lose if one lineup has a bad night. **Order** switches the cards between best-1v1-first and projected points.

## Results tracker

- On any lineup, press **I entered this**, then choose the format (Tournament, Double Up / 50-50, or 1v1) and add the entry fee and number of entries. For 1v1s, enter your opponent's score when you settle.
- Open **Results** in the sidebar. Once the stats are in (NBA usually next morning, cricket within a day or two), Tip-Off works out the score. Add what you won (0 if nothing) and the cash line, then press Save.
- Results shows your cash rate, profit, return on entry fees, average score versus the cash line, a running profit chart, and a breakdown by contest type.
- **Import your Draftstars history:** on Draftstars go to Account → History, export to CSV, and upload it with **Import Draftstars history** on the Results page. Every paid salary-cap entry comes in with its score, finishing position, winnings and 1v1 opponent. Rapid Fire and free entries are skipped, re-uploading only adds new entries, and entries you logged with "I entered this" are matched rather than duplicated.
- Results are stored in your browser. Use **Export results** and **Import results** to back them up or move them between phone and computer.

## NBA contest types

| Type | Lineup | Cap |
|---|---|---|
| Full-night (e.g. "NBA $20,000+ Sunday") | 2 PG, 2 SG, 2 SF, 2 PF, 1 C | $100,000 |
| Single-game (e.g. "Trail Blazers v Grizzlies") | 1 Captain (1.5× points, 1.5× salary) + 5 Flex | $75,000 |

Contests on the same games (the $20k, the $2 Mini, the Micro…) use the same player list, so they get one shared set of 3 lineups.

## Using it

1. On Draftstars, open the contest and click **Enter** to get to the lineup page.
2. Press **Ctrl+A** (Mac: **Cmd+A**), then **Ctrl+C**, to copy the whole page.
3. Paste it into the box on this page and click **Build 3 lineups**. Repeat for each contest.
4. Each contest appears in the sidebar. Click **Give me 3 more** for extra lineups that differ from the earlier ones.
5. **Click any player** to open his rundown:
   - why he's in the lineup: value, form, role, matchup, home or away, injured teammates, and the best swap the cap allows
   - a breakdown of his projection: the starting point from his averages, then exactly how much the matchup, home court, rest, pace, injuries and lineup changes add or take away
   - his last 5 Draftstars scores
6. Under **Every player's projection**, tick **Lock** or **Leave out**, then click **Rebuild lineups**.
7. Enter the lineups yourself on Draftstars. Late injury news? Click **Update player list** and paste again. Your locks are kept.

Contests are saved in your browser until the next day, so you can close the page and come back.

The stats update automatically every day (ESPN box scores, via the open sportsdataverse project). The green status line shows the latest game included.

## Putting it on GitHub (one-off, about 5 minutes)

1. Sign in to github.com and click **+ → New repository**. Name it something like `nba-lineups`, set it to **Public**, and click **Create repository**.
2. On the new repo page, click **uploading an existing file**. Drag in **everything inside this folder** (`index.html`, `README.md`, `.nojekyll`, and the `js` and `vendor` folders), then click **Commit changes**.
   - Your computer may hide `.nojekyll` because its name starts with a dot. If so, skip it; the site still works.
3. Go to **Settings → Pages**. Under "Build and deployment", set Source to **Deploy from a branch**, Branch to **main**, folder **/ (root)**, and click **Save**.
4. Wait a minute, then refresh. GitHub shows your link, like `https://YOUR-NAME.github.io/nba-lineups/`. Bookmark it; it works on your phone too.

A public repo makes the page code visible to anyone. It contains no personal or account information.

## Before using real money

Projections are averages, and real scores swing a lot. Paper-trade first: build lineups for a few weeks without entering,
then compare their scores with each contest's winning and cashing scores. Only play for money once they'd have
cashed comfortably more than half the time. Draftstars keeps roughly 10–15% of entry fees, so roughly break-even isn't enough.

Gambling help: gamblinghelponline.org.au · 1800 858 858

## Files

- `index.html`: the dashboard page
- `js/core.js`: stats processing and the projection model
- `js/parse.js`: reads pasted Draftstars text or a Player CSV
- `js/optimize.js`: finds the best lineups under the cap
- `explain.js`: writes the NBA player rundowns
- `results.js`: results tracker and chance-to-cash
- `cricket.js`, `cricket-explain.js`: cricket model and rundowns
- `scripts/build-cricket-data.mjs`: builds the cricket stats file (run by the GitHub Action)
- `js/app.js`: the dashboard
- `vendor/`: open-source libraries bundled in (hyparquet reads the stats files, fzstd decompresses them, HiGHS solves the lineups; all MIT-licensed)
