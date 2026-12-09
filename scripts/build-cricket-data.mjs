// Builds data/cricket.json from Cricsheet ball-by-ball data (men's T20 leagues + T20 internationals).
// Runs on GitHub's servers every morning via .github/workflows/cricket-data.yml. Node 20+, no packages needed.
// Cricsheet data: https://cricsheet.org (Open Data Commons Attribution License)
import { execSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

const SOURCES = {          // Cricsheet download code -> short label
  bbl: "BBL", t20s_male: "T20I", ipl: "IPL", psl: "PSL", cpl: "CPL", sat: "SA20", ilt: "ILT20",
  ntb: "Blast", ssm: "Super Smash", bpl: "BPL", lpl: "LPL", mlc: "MLC",
};
const YEARS_BACK = 3;
const WORK = "/tmp/cricsheet";
const OUT = "data/cricket.json";

// Draftstars T20 scoring (Rules & Scoring, checked Dec 2026)
export function fantasy(s) {
  let p = 0;
  if (s.batted) {
    p += s.runs + 2 * s.sixes;
    if (s.out && s.runs === 0) p -= 10;
    if (s.runs >= 100) p += 30; else if (s.runs >= 50) p += 10;
    if (s.balls > 0) {
      const sr = s.runs / s.balls * 100;
      if (sr > 160) p += 0.5 * s.runs; else if (sr >= 130) p += 0.25 * s.runs;
    }
  }
  if (s.legal > 0) {
    p += 20 * s.wkts + 15 * s.maidens - s.wn;
    if (s.wkts >= 5) p += 30; else if (s.wkts >= 3) p += 10;
    const econ = s.conceded / (s.legal / 6);
    if (econ <= 5.5) p += 2 * s.legal; else if (econ <= 7.0) p += 1 * s.legal;
  }
  p += 10 * (s.ct + s.ro + s.st);
  return Math.round(p * 100) / 100;
}

const BOWLER_WICKETS = new Set(["bowled", "caught", "caught and bowled", "lbw", "stumped", "hit wicket"]);

export function processMatch(m) {
  const info = m.info;
  if (info.gender !== "male" || !["T20", "IT20"].includes(info.match_type) || (info.balls_per_over || 6) !== 6) return null;
  const teams = info.teams;
  const reg = info.registry?.people || {};
  const stats = new Map();
  const S = (name, teamIdx) => {
    if (!stats.has(name)) stats.set(name, { name, team: teamIdx, batPos: 0, batted: false, runs: 0, balls: 0, fours: 0, sixes: 0, out: false,
      legal: 0, conceded: 0, wkts: 0, maidens: 0, wn: 0, ct: 0, ro: 0, st: 0, overs: new Map() });
    return stats.get(name);
  };
  teams.forEach((t, i) => (info.players?.[t] || []).forEach(n => S(n, i)));
  for (const inn of m.innings || []) {
    if (inn.super_over) continue;
    const bat = teams.indexOf(inn.team), bowl = 1 - bat;
    let order = 0;
    const seen = new Set();
    const arrive = (n) => { if (!seen.has(n)) { seen.add(n); const s = S(n, bat); s.batted = true; s.batPos = ++order; } };
    for (const ov of inn.overs || []) {
      for (const d of ov.deliveries || []) {
        arrive(d.batter); arrive(d.non_striker);
        const ex = d.extras || {};
        const b = S(d.batter, bat), w = S(d.bowler, bowl);
        const wide = !!ex.wides, nb = !!ex.noballs;
        b.runs += d.runs.batter;
        if (!wide) b.balls += 1;
        if (d.runs.batter === 4 && !d.runs.non_boundary) b.fours += 1;
        if (d.runs.batter === 6) b.sixes += 1;
        const conceded = d.runs.batter + (ex.wides || 0) + (ex.noballs || 0);
        w.conceded += conceded;
        if (!wide && !nb) w.legal += 1;
        if (wide) w.wn += 1;
        if (nb) w.wn += 1;
        const key = inn.team + "|" + ov.over;
        const o = w.overs.get(key) || { legal: 0, conceded: 0 }; o.legal += !wide && !nb ? 1 : 0; o.conceded += conceded; w.overs.set(key, o);
        for (const wk of d.wickets || []) {
          if (!seen.has(wk.player_out)) arrive(wk.player_out);
          if (!/^retired/.test(wk.kind)) S(wk.player_out, bat).out = true;
          if (BOWLER_WICKETS.has(wk.kind)) w.wkts += 1;
          const fielders = (wk.fielders || []).filter(f => !f.substitute).map(f => f.name).filter(Boolean);
          if (wk.kind === "caught") fielders.slice(0, 1).forEach(f => S(f, bowl).ct += 1);
          if (wk.kind === "caught and bowled") w.ct += 1;
          if (wk.kind === "stumped") fielders.slice(0, 1).forEach(f => S(f, bowl).st += 1);
          if (wk.kind === "run out") fielders.forEach(f => S(f, bowl).ro += 1);
        }
      }
    }
  }
  const rows = [];
  for (const s of stats.values()) {
    for (const o of s.overs.values()) if (o.legal === 6 && o.conceded === 0) s.maidens += 1;
    const id = reg[s.name] || s.name;
    rows.push([id, s.team, s.batPos, s.runs, s.balls, s.fours, s.sixes, s.out ? 1 : 0, s.legal, s.conceded, s.wkts, s.maidens, s.wn,
               s.ct, s.ro, s.st, fantasy(s)]);
  }
  return { d: info.dates[0], v: info.venue || "", t: teams, toss: info.toss ? [teams.indexOf(info.toss.winner), info.toss.decision === "bat" ? 1 : 0] : null,
           first: m.innings?.[0] ? teams.indexOf(m.innings[0].team) : -1, r: rows, names: Object.fromEntries([...stats.values()].map(s => [reg[s.name] || s.name, s.name])) };
}

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

async function main() {
  rmSync(WORK, { recursive: true, force: true }); mkdirSync(WORK, { recursive: true });
  const cutoff = new Date(Date.now() - YEARS_BACK * 365.25 * 86400000).toISOString().slice(0, 10);
  const matches = [], names = {};
  for (const [code, label] of Object.entries(SOURCES)) {
    const zip = join(WORK, code + ".zip"), dir = join(WORK, code);
    try { await download(`https://cricsheet.org/downloads/${code}_json.zip`, zip); }
    catch (e) { console.log(`skip ${code}: ${e.message}`); continue; }
    mkdirSync(dir); execSync(`unzip -q -o ${zip} -d ${dir}`);
    let n = 0;
    for (const f of readdirSync(dir).filter(f => f.endsWith(".json"))) {
      const m = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (!m.info?.dates?.[0] || m.info.dates[0] < cutoff) continue;
      const out = processMatch(m);
      if (!out) continue;
      out.e = label; out.id = f.replace(".json", "");
      Object.assign(names, out.names); delete out.names;
      matches.push(out); n++;
    }
    console.log(`${label}: ${n} matches since ${cutoff}`);
  }
  // Other spellings of each player's name (e.g. "Mitchell Marsh" for "MR Marsh"), when Cricsheet has them
  const alt = {};
  try {
    await download("https://cricsheet.org/register/names.csv", join(WORK, "names.csv"));
    for (const line of readFileSync(join(WORK, "names.csv"), "utf8").split("\n").slice(1)) {
      const m = line.match(/^([^,]+),"?([^"]*)"?\s*$/);
      if (m && names[m[1]]) (alt[m[1]] ||= []).push(m[2]);
    }
  } catch (e) { console.log("names.csv skipped:", e.message); }
  matches.sort((a, b) => a.d.localeCompare(b.d) || a.id.localeCompare(b.id));
  const players = Object.fromEntries(Object.entries(names).map(([id, n]) => [id, alt[id] ? [n, [...new Set(alt[id])].filter(x => x !== n)] : [n]]));
  mkdirSync("data", { recursive: true });
  writeFileSync(OUT, JSON.stringify({ built: new Date().toISOString(), latest: matches.at(-1)?.d, players, matches }));
  console.log(`wrote ${OUT}: ${matches.length} matches, ${Object.keys(players).length} players, latest ${matches.at(-1)?.d}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1); });
