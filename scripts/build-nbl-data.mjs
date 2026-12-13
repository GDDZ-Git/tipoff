// Builds data/nbl.json from the nblR data releases (NBL box scores, updated daily during the season).
// Runs on GitHub's servers via .github/workflows/nbl-data.yml. Node 20+, no packages needed.
// Data: https://github.com/JaseZiv/nblr_data (from the nblR R package by Jason Zivkovic)
// To test with files you've already downloaded: NBL_LOCAL=/path/to/folder node scripts/build-nbl-data.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const BASE = "https://github.com/JaseZiv/nblr_data/releases/download";
const FIRST_SEASON = 2024;          // 2023-24 onwards (labelled by the year a season ends)
const OUT = "data/nbl.json";

// Team codes as Draftstars shows them; the data uses the same codes from 2025-26, and nicknames before that.
export const NBL_TEAMS = {
  "adelaide 36ers": "ADL", "brisbane bullets": "BRI", "cairns taipans": "CNS", "illawarra hawks": "ILL",
  "melbourne united": "MEL", "new zealand breakers": "NZL", "nz breakers": "NZL", "perth wildcats": "PER",
  "south east melbourne phoenix": "SEM", "sydney kings": "SYD", "tasmania jackjumpers": "TAS",
};

async function load(name) {
  if (process.env.NBL_LOCAL) return readFileSync(`${process.env.NBL_LOCAL}/${name}`, "utf8");
  const tag = { "box_player.csv": "box_player", "results_wide.csv": "match_results" }[name];
  const res = await fetch(`${BASE}/${tag}/${name}`);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return res.text();
}

export function parseCsv(text) {
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const head = rows.shift();
  return rows.filter(r => r.length === head.length).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] === "NA" ? "" : r[i]])));
}

const seasonNum = (s) => Number(String(s).split("-")[1] || s);
const teamCode = (name) => NBL_TEAMS[String(name).toLowerCase().trim()] || null;
const minutes = (m, secs) => { if (/^\d+:\d+$/.test(m)) { const [a, b] = m.split(":").map(Number); return a + b / 60; } return secs ? Number(secs) / 60 : 0; };
// Local (Australian eastern) date of a UTC tip-off time
const localDate = (utc) => new Date(Date.parse(utc.replace(" ", "T") + "Z") + 10 * 3600e3).toISOString().slice(0, 10);

async function main() {
  const results = parseCsv(await load("results_wide.csv"));
  const box = parseCsv(await load("box_player.csv"));
  const games = new Map();
  for (const r of results) {
    if (seasonNum(r.season) < FIRST_SEASON || r.match_status !== "COMPLETE") continue;
    const utc = r.match_time_utc || "";
    if (!utc) continue;
    games.set(r.match_id, { date: localDate(utc), utc, season: seasonNum(r.season), finals: r.match_type === "FINALS" || r.match_type === "",
      home: teamCode(r.home_team_name), away: teamCode(r.away_team_name), hs: Number(r.home_score_string), as: Number(r.away_score_string) });
  }
  const order = [...games.entries()].sort((a, b) => a[1].utc.localeCompare(b[1].utc));
  const gid = new Map(order.map(([id], i) => [id, i + 1]));
  const names = [], pidOf = new Map();
  const out = [];
  for (const b of box) {
    const g = games.get(b.match_id); if (!g) continue;
    const team = teamCode(b.team_name), opp = teamCode(b.opp_name);
    if (!team || !opp) continue;
    const name = `${b.first_name} ${b.family_name}`.replace(/\s+/g, " ").trim(); if (!name) continue;
    const key = name.toLowerCase();
    if (!pidOf.has(key)) { pidOf.set(key, names.length); names.push(name); }
    const home = team === g.home ? 1 : 0;
    const n = (k) => Number(b[k]) || 0;
    // [game, player, team, opp, home, pos, starter, minutes, pts, reb, ast, stl, blk, tov, 3pm, teamPts, oppPts]
    out.push([gid.get(b.match_id), pidOf.get(key), team, opp, home, b.playing_position || "F", n("starter") ? 1 : 0,
      Math.round(minutes(b.minutes, b.seconds) * 100) / 100, n("points"), n("rebounds_total"), n("assists"), n("steals"), n("blocks"), n("turnovers"),
      n("three_pointers_made"), home ? g.hs : g.as, home ? g.as : g.hs]);
  }
  const gameList = order.map(([id, g]) => [gid.get(id), g.date, g.season, g.home, g.away]);
  // this season's games still to come (or played but not in the data yet): [utc, local date, home, away]
  const now = Math.max(...results.map(r => seasonNum(r.season)).filter(Number.isFinite));
  const scheduled = results.filter(r => seasonNum(r.season) === now && r.match_status !== "COMPLETE" && r.match_time_utc)
    .map(r => [r.match_time_utc.replace(" ", "T"), localDate(r.match_time_utc), teamCode(r.home_team_name), teamCode(r.away_team_name)])
    .filter(g => g[2] && g[3]).sort((a, b) => a[0].localeCompare(b[0])).slice(0, 40);
  const latest = order.length ? order[order.length - 1][1].date : null;
  const json = { source: "nblR (github.com/JaseZiv/nblr_data)", built: new Date().toISOString(), latest,
    cols: ["game", "player", "team", "opp", "home", "pos", "starter", "min", "pts", "reb", "ast", "stl", "blk", "tov", "tpm", "teamPts", "oppPts"],
    games: gameList, scheduled, players: names, rows: out };
  mkdirSync("data", { recursive: true });
  writeFileSync(OUT, JSON.stringify(json));
  console.log(`Saved ${OUT}: ${gameList.length} games, ${names.length} players, ${out.length} player-games, latest ${latest}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1); });
