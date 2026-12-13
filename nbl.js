// NBL (Australia's National Basketball League): turns data/nbl.json into the same rows the NBA model uses, so
// projections, Safe picks, minutes-down warnings, injury returns and team strength all work the same way.
// Data: nblR box scores (github.com/JaseZiv/nblr_data), rebuilt daily by .github/workflows/nbl-data.yml.
import { fantasyPoints, buildHistory, trainModel, NBL_CODES } from "./core.js";

export const NBL_DATA_URL = "./data/nbl.json";
export const NBL_GAME_MINUTES = 40;
export { NBL_CODES };

const posGroup = (p) => { const s = String(p || "F").toUpperCase(); return s.startsWith("C") ? "C" : s.startsWith("G") || s === "PG" || s === "SG" ? "G" : "F"; };
const dayNum = (d) => Math.floor(Date.parse(d + "T00:00:00Z") / 86400000);

export function nblRows(data) {
  const games = new Map(data.games.map(([id, date, season]) => [id, { date, season }]));
  const rows = [];
  for (const [gid, pi, team, opp, home, pos, starter, min, pts, reb, ast, stl, blk, tov, tpm, teamPts, oppPts] of data.rows) {
    const g = games.get(gid); if (!g) continue;
    const played = min > 0;
    rows.push({ gid, season: g.season, date: g.date, day: dayNum(g.date), pid: 1e6 + pi, name: data.players[pi], team, opp, home,
      pos: posGroup(pos), starter, dnp: !played, injured: false, min, played,
      fpts: played ? fantasyPoints({ points: pts, rebounds: reb, assists: ast, steals: stl, blocks: blk, turnovers: tov, three_point_field_goals_made: tpm }) : 0,
      teamPts, oppPts });
  }
  rows.sort((a, b) => a.day - b.day || a.gid - b.gid);
  return rows;
}

export function buildNbl(data) {
  const rows = nblRows(data);
  const hist = buildHistory(rows);
  hist.gameMinutes = NBL_GAME_MINUTES; hist.leagueName = "NBL"; hist.maxGap = 24;   // NBL teams can go 2+ weeks between games
  const model = trainModel(hist.feats);
  // games already played that the stats don't have yet (the nblR data updates once a day)
  const now = Date.now(), have = new Set(data.games.map(g => g[3] + g[4] + g[1]));
  const missing = (data.scheduled || []).filter(([utc, date, home, away]) => Date.parse(utc + "Z") + 3 * 3600e3 < now && !have.has(home + away + date))
    .map(([, date, home, away]) => [date, home, away]);
  return { hist, model, latest: data.latest, rows, missing };
}
