// Cricket (Draftstars T20 / BBL): stats history, projection model, player matching and explanations.
import { fitRidge, fitSpread, sampleStd } from "./core.js";

export const CRICKET_DATA_URL = new URL("./data/cricket.json", import.meta.url).href;

// Draftstars team codes -> Cricsheet team names and home grounds
export const BBL_TEAMS = {
  ADS: ["Adelaide Strikers", "adelaide oval"], BRH: ["Brisbane Heat", "brisbane cricket ground"],
  HBH: ["Hobart Hurricanes", "bellerive oval"], MLR: ["Melbourne Renegades", "marvel stadium"],
  MLS: ["Melbourne Stars", "melbourne cricket ground"], PER: ["Perth Scorchers", "perth stadium"],
  SYS: ["Sydney Sixers", "sydney cricket ground"], SYT: ["Sydney Thunder", "sydney showground stadium"],
};
const TEAM_ALIAS = { ADL: "ADS", STR: "ADS", BRI: "BRH", HEA: "BRH", HOB: "HBH", HUR: "HBH", REN: "MLR", MRE: "MLR",
  STA: "MLS", MST: "MLS", PS: "PER", SCO: "PER", SIX: "SYS", SS: "SYS", THU: "SYT", ST: "SYT" };
export const normCricTeam = (t) => {
  t = String(t || "").trim().toUpperCase();
  if (TEAM_ALIAS[t]) return TEAM_ALIAS[t];
  const full = Object.entries(BBL_TEAMS).find(([, [n]]) => n.toUpperCase() === t || n.toUpperCase().split(" ").slice(-1)[0] === t.split(" ").slice(-1)[0]);
  return full ? full[0] : t;
};

const VENUE_ALIAS = [["docklands", "marvel stadium"], ["optus stadium", "perth stadium"], ["gabba", "brisbane cricket ground"],
  ["woolloongabba", "brisbane cricket ground"], ["blundstone", "bellerive oval"], ["ninja stadium", "bellerive oval"],
  ["engie stadium", "sydney showground stadium"], ["sydney showground", "sydney showground stadium"]];
export function venueKey(v) {
  let s = String(v || "").toLowerCase().split(",")[0].trim();
  for (const [a, b] of VENUE_ALIAS) if (s.includes(a)) return b;
  return s;
}

const FULL_MEMBERS = new Set(["Australia", "England", "India", "New Zealand", "Pakistan", "South Africa", "Sri Lanka",
  "West Indies", "Bangladesh", "Afghanistan", "Ireland", "Zimbabwe"]);

// Draftstars T20 points split into batting / bowling / fielding (same rules as the data builder)
// row: [id, team, batPos, runs, balls, fours, sixes, out, legal, conceded, wkts, maidens, wn, ct, ro, st, fpts]
export function split(r) {
  const [, , batPos, runs, balls, , sixes, out, legal, conceded, wkts, maidens, wn, ct, ro, st] = r;
  let bat = 0, bowl = 0;
  if (batPos > 0) {
    bat = runs + 2 * sixes - (out && runs === 0 ? 10 : 0) + (runs >= 100 ? 30 : runs >= 50 ? 10 : 0);
    if (balls > 0) { const sr = runs / balls * 100; bat += sr > 160 ? 0.5 * runs : sr >= 130 ? 0.25 * runs : 0; }
  }
  if (legal > 0) {
    const econ = conceded / (legal / 6);
    bowl = 20 * wkts + 15 * maidens - wn + (wkts >= 5 ? 30 : wkts >= 3 ? 10 : 0) + (econ <= 5.5 ? 2 * legal : econ <= 7 ? legal : 0);
  }
  return { bat, bowl, field: 10 * (ct + ro + st) };
}

class EWM {
  constructor(hl) { this.d = Math.pow(0.5, 1 / hl); this.s = 0; this.w = 0; }
  add(x) { this.s = this.s * this.d + x; this.w = this.w * this.d + 1; }
  get v() { return this.w ? this.s / this.w : NaN; }
}

class CPlayer {
  constructor() {
    this.f = new EWM(8); this.bat = new EWM(8); this.bowl = new EWM(8); this.field = new EWM(12);
    this.fL = new EWM(30); this.batL = new EWM(30); this.bowlL = new EWM(30); this.bbl = new EWM(12);
    this.balls = new EWM(6); this.pos = new EWM(6); this.batted = new EWM(6);
    this.n = 0; this.last = null; this.recent = []; this.team = null; this.teams = new Map(); this.last10 = [];
  }
  snap(day) {
    return { n: this.n, f: this.f.v, bat: this.bat.v, bowl: this.bowl.v, field: this.field.v, balls: this.balls.v,
             fL: this.fL.v, batL: this.batL.v, bowlL: this.bowlL.v, bbl: this.bbl.v, nBbl: this.nBbl || 0,
             pos: this.pos.v, batted: this.batted.v, daysOff: this.last == null ? 400 : day - this.last, recent: [...this.recent],
             std10: sampleStd(this.last10) };
  }
  update(r, sp, m, day) {
    this.f.add(r[16]); this.bat.add(sp.bat); this.bowl.add(sp.bowl); this.field.add(sp.field);
    this.fL.add(r[16]); this.batL.add(sp.bat); this.bowlL.add(sp.bowl);
    if (m.e === "BBL") { this.bbl.add(r[16]); this.nBbl = (this.nBbl || 0) + 1; }
    this.balls.add(r[8]); this.pos.add(r[2] > 0 ? r[2] : 11); this.batted.add(r[2] > 0 ? 1 : 0);
    this.n++; this.last = day;
    this.last10.push(r[16]); if (this.last10.length > 10) this.last10.shift();
    this.recent.push({ d: m.d, e: m.e, vs: m.t[1 - r[1]], f: r[16], runs: r[3], balls: r[4], wkts: r[10], overs: r[8] / 6, bp: r[2] });
    if (this.recent.length > 6) this.recent.shift();
    this.team = m.t[r[1]];
    if (m.e === "BBL") this.bblTeam = m.t[r[1]];
  }
}

const dayNum = (d) => Math.floor(Date.parse(d + "T00:00:00Z") / 86400000);
const mean = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;

// Strength of a side from its (expected) XI: bowling = best 5 bowlers' recent bowling points, batting = top 7 batters
export function sideStrength(snaps, weights) {
  const w = weights || snaps.map(() => 1);
  const bowl = snaps.map((s, i) => ({ v: isFinite(s.bowl) ? s.bowl : 0, k: isFinite(s.balls) ? s.balls : 0, w: w[i] }))
    .sort((a, b) => b.k * b.w - a.k * a.w).slice(0, 5);
  const bat = snaps.map((s, i) => ({ v: isFinite(s.bat) ? s.bat : 0, w: w[i] })).sort((a, b) => b.v * b.w - a.v * a.w).slice(0, 7);
  const wavg = (a) => { const W = a.reduce((x, y) => x + y.w, 0); return W ? a.reduce((x, y) => x + y.v * y.w, 0) / W : NaN; };
  return { bowl: wavg(bowl), bat: wavg(bat) };
}

export function features(s, ctx) {
  const f = isFinite(s.f) ? s.f : 25, bat = isFinite(s.bat) ? s.bat : 12, bowl = isFinite(s.bowl) ? s.bowl : 8;
  const field = isFinite(s.field) ? s.field : 4, balls = isFinite(s.balls) ? s.balls : 6, pos = isFinite(s.pos) ? s.pos : 8;
  const batted = isFinite(s.batted) ? s.batted : 0.6;
  const L = ctx.league;
  const oppBowl = isFinite(ctx.oppBowl) ? ctx.oppBowl / L.bowl - 1 : 0;      // + = stronger bowling attack against him
  const oppBat = isFinite(ctx.oppBat) ? ctx.oppBat / L.bat - 1 : 0;         // + = stronger batting line-up against him
  const venue = isFinite(ctx.venue) ? ctx.venue - 1 : 0;                      // + = high-scoring ground
  const home = ctx.home == null ? 0 : ctx.home - 0.5;
  const fL = isFinite(s.fL) ? s.fL : f, batL = isFinite(s.batL) ? s.batL : bat, bowlL = isFinite(s.bowlL) ? s.bowlL : bowl;
  const bblF = isFinite(s.bbl) ? s.bbl : fL, bblW = Math.min(s.nBbl || 0, 10) / 10;
  const x = [f, bat, bowl, field, balls, pos, batted, Math.min(s.n, 30) / 30, s.n < 3 ? 1 : 0,
    oppBowl * bat, oppBat * bowl, venue * bat, venue * bowl, home * f, home, ctx.bbl ? 1 : 0, s.daysOff > 120 ? 1 : 0,
    fL, batL, bowlL, bblW * bblF + (1 - bblW) * fL, Math.max(0, 7 - pos) * batL / 6, balls * bowlL / 24];
  return { x, parts: { oppBowl, oppBat, venue, home } };
}
export const CRIC_ADJ = { matchup: [9, 10], ground: [11, 12], home: [13, 14] };

export function buildCricketHistory(data) {
  const players = new Map(), venueTot = new Map();
  const P = (id) => players.get(id) || (players.set(id, new CPlayer()), players.get(id));
  const feats = [];
  const leagueAcc = { bowl: [], bat: [] };
  let league = { bowl: 30, bat: 18 };
  let bblMatchMean = 39 * 22;
  for (const m of data.matches) {
    const day = dayNum(m.d);
    const snaps = m.r.map(r => P(r[0]).snap(day));
    const sides = [0, 1].map(t => sideStrength(snaps.filter((_, i) => m.r[i][1] === t)));
    const vk = venueKey(m.v), vt = venueTot.get(vk);
    const venueRel = vt && vt.n >= 3 ? (vt.s / vt.n) / bblMatchMean : 1;
    const major = m.e !== "T20I" || (FULL_MEMBERS.has(m.t[0]) && FULL_MEMBERS.has(m.t[1]));
    m.r.forEach((r, i) => {
      const t = r[1];
      const ctx = { league, oppBowl: sides[1 - t].bowl, oppBat: sides[1 - t].bat, venue: m.e === "BBL" ? venueRel : 1,
                    home: m.e === "BBL" ? (venueKey(m.v) === homeVenueOf(m.t[t]) ? 1 : 0) : null, bbl: m.e === "BBL" };
      const { x } = features(snaps[i], ctx);
      feats.push({ x, y: r[16], day, bbl: m.e === "BBL", major, n: snaps[i].n, sd10: snaps[i].std10 });
    });
    m.r.forEach((r, i) => P(r[0]).update(r, split(r), m, day));
    if (major) { for (const s of sides) { if (isFinite(s.bowl)) leagueAcc.bowl.push(s.bowl); if (isFinite(s.bat)) leagueAcc.bat.push(s.bat); }
      if (leagueAcc.bowl.length > 400) { leagueAcc.bowl.splice(0, 100); leagueAcc.bat.splice(0, 100); }
      league = { bowl: mean(leagueAcc.bowl) || 30, bat: mean(leagueAcc.bat) || 18 }; }
    if (m.e === "BBL") {
      const tot = m.r.reduce((a, r) => a + r[16], 0);
      const v = venueTot.get(vk) || { s: 0, n: 0 }; v.s += tot; v.n += 1; venueTot.set(vk, v);
      bblMatchMean = 0.95 * bblMatchMean + 0.05 * tot;
    }
  }
  return { players, venueTot, league, bblMatchMean, feats, names: data.players, latest: data.latest, matches: data.matches };
}

function homeVenueOf(teamName) {
  const e = Object.values(BBL_TEAMS).find(([n]) => n === teamName);
  return e ? e[1] : null;
}

export function trainCricket(feats, toDay = Infinity) {
  const X = [], y = [], sd10 = [];
  for (const f of feats) if (f.major && f.n >= 3 && f.day < toDay) { X.push(f.x); y.push(f.y); sd10.push(f.sd10); }
  const m = fitRidge(X, y, 3.0);
  m.sdOf = fitSpread(X.map(x => m.predict(x)), y, sd10);
  const p = X[0].length;
  m.explain = (x) => {
    let raw = m.ymu; for (let k = 0; k < p; k++) raw += m.w[k] * (x[k] - m.mu[k]) / m.sd[k];
    const parts = {}; let adj = 0;
    for (const [name, idx] of Object.entries(CRIC_ADJ)) { parts[name] = idx.reduce((a, k) => a + m.w[k] * x[k] / m.sd[k], 0); adj += parts[name]; }
    return { base: raw - adj, parts, total: Math.max(0, raw) };
  };
  return m;
}

// ---------- matching Draftstars names to Cricsheet players ----------
const norm = (s) => String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean);
export function makeMatcher(hist) {
  const full = new Map(), bySurname = new Map();
  for (const [id, [name, alts]] of Object.entries(hist.names)) {
    for (const n of [name, ...(alts || [])]) { const k = norm(n).join(" "); if (!full.has(k)) full.set(k, []); full.get(k).push(id); }
    const t = norm(name); const sur = t[t.length - 1];
    if (!bySurname.has(sur)) bySurname.set(sur, []); bySurname.get(sur).push({ id, initials: t.slice(0, -1).join("") });
  }
  const recency = (id) => hist.players.get(id)?.last ?? -1;
  return (dsName, teamName) => {
    const t = norm(dsName);
    let ids = full.get(t.join(" ")) || [];
    if (!ids.length && t.length >= 2) {                 // "Cooper Connolly" vs "CJ Connolly": same surname, same first initial
      ids = (bySurname.get(t[t.length - 1]) || []).filter(c => c.initials[0] === t[0][0]).map(c => c.id);
    }
    if (!ids.length) return null;
    const sameTeam = ids.filter(id => hist.players.get(id)?.team === teamName);
    const pool = sameTeam.length ? sameTeam : ids;
    return pool.sort((a, b) => recency(b) - recency(a))[0];
  };
}

// ---------- tonight's match ----------
// slate players: {name, positions:["BAT"]|["BOW"]|["BAT","BOW"], salary, status, out, game:{home, away}, dsAvg, dsForm}
export function projectCricket(slatePlayers, hist, model, todayStr) {
  const day = dayNum(todayStr);
  const match = makeMatcher(hist);
  const codes = [slatePlayers[0]?.game.home, slatePlayers[0]?.game.away];
  // which team is each player on? Use his most recent team; Draftstars only shows the match
  const rows = slatePlayers.map(sp => {
    if (sp.team && codes.includes(sp.team)) {           // Draftstars told us his team (bold in the copied page)
      const id = match(sp.name, BBL_TEAMS[sp.team]?.[0]);
      return { sp, id, p: id ? hist.players.get(id) : null, team: sp.team, teamKnown: true };
    }
    let id = null, team = null;
    for (const code of codes) { const tn = BBL_TEAMS[code]?.[0]; const cand = match(sp.name, tn); const q = cand && hist.players.get(cand); if (q && (q.team === tn || q.bblTeam === tn)) { id = cand; team = code; break; } }
    if (!id) id = match(sp.name, null);
    if (id && !team) { const p = hist.players.get(id); team = codes.find(c => BBL_TEAMS[c]?.[0] === (p?.bblTeam || p?.team)) || null; }
    return { sp, id, p: id ? hist.players.get(id) : null, team, teamKnown: false };
  });
  // unknown team: put him with the side whose players cost about the same total (keeps squads balanced)
  for (const r of rows) if (!r.team) {
    const cnt = codes.map(c => rows.filter(x => x.team === c).length);
    r.team = cnt[0] <= cnt[1] ? codes[0] : codes[1];
  }
  // chance of making the XI
  const confirmed = new Set(rows.filter(r => /(^|\s)(S|ES|IN|P|PLAYING)(\s|$)/.test(r.sp.status)).map(r => r.team));
  for (const code of codes) {
    const team = rows.filter(r => r.team === code).sort((a, b) => b.sp.salary - a.sp.salary);
    team.forEach((r, i) => {
      if (r.sp.out) r.pPlay = 0;
      else if (/(^|\s)(S|ES|IN|P|PLAYING)(\s|$)/.test(r.sp.status)) r.pPlay = 1;
      else if (confirmed.has(code)) r.pPlay = 0;          // XI announced and he's not in it
      else {
        const byPrice = i < 8 ? 0.92 : i < 10 ? 0.8 : i < 12 ? 0.55 : i < 14 ? 0.3 : 0.12;
        const recentFor = r.p && r.p.team === BBL_TEAMS[code]?.[0] && day - r.p.last < 400;
        r.pPlay = recentFor ? Math.min(0.97, byPrice + 0.05) : byPrice;
        r.pBasis = "price";
      }
    });
  }
  // expected XIs -> strength of each side
  const snapOf = (r) => r.p ? r.p.snap(day) : { n: 0, nBbl: 0, f: NaN, fL: NaN, bat: NaN, batL: NaN, bowl: NaN, bowlL: NaN, bbl: NaN, field: NaN, balls: NaN, pos: NaN, batted: NaN, daysOff: 400, recent: [] };
  const strength = {};
  for (const code of codes) {
    const t = rows.filter(r => r.team === code);
    strength[code] = sideStrength(t.map(snapOf), t.map(r => r.pPlay));
  }
  const home = codes[0], vk = BBL_TEAMS[home]?.[1], vt = hist.venueTot.get(vk);
  const venueRel = vt && vt.n >= 3 ? (vt.s / vt.n) / hist.bblMatchMean : 1;
  const out = rows.map(r => {
    const s = snapOf(r), opp = r.team === codes[0] ? codes[1] : codes[0];
    const { x, parts } = features(s, { league: hist.league, oppBowl: strength[opp].bowl, oppBat: strength[opp].bat, venue: venueRel,
                                       home: r.team === home ? 1 : 0, bbl: true });
    let ifPlays = model.predict(x);
    let note = "";
    if (!r.p || s.n < 3) {                               // little or no T20 history: lean on Draftstars' own average
      const ds = isFinite(r.sp.dsAvg) ? (isFinite(r.sp.dsForm) ? 0.6 * r.sp.dsAvg + 0.4 * r.sp.dsForm : r.sp.dsAvg) : NaN;
      if (isFinite(ds)) ifPlays = r.p ? 0.5 * ifPlays + 0.5 * ds : ds;
      note = r.p ? "only a few T20 games on record" : "no T20 history found - using Draftstars' average";
    }
    return { ...r.sp, id: r.id, team: r.team, teamGuess: !r.teamKnown, opp, ifPlays, pPlay: r.pPlay, pBasis: r.pBasis, snap: s, x, parts,
             explain: model.explain(x), venue: vk, venueRel, note, cricName: r.id ? hist.names[r.id][0] : null };
  });
  // The Sub: if he's left out, Draftstars swaps in the next player from his team, same position, same or lower salary
  for (const p of out) {
    const subs = out.filter(q => q !== p && q.team === p.team && q.salary <= p.salary && q.positions.some(x => p.positions.includes(x)))
      .sort((a, b) => b.salary - a.salary);
    p.subProj = subs.length ? subs[0].ifPlays * Math.max(0.5, subs[0].pPlay) : 0;
    p.subName = subs[0]?.name || null;
    p.proj = p.out || p.pPlay === 0 ? 0 : p.pPlay * p.ifPlays + (1 - p.pPlay) * p.subProj;
    // spread of outcomes: his usual swing if he plays, plus the chance he's subbed out
    const sdPlay = model.sdOf(p.ifPlays, p.snap?.std10);
    const ex2 = p.pPlay * (sdPlay ** 2 + p.ifPlays ** 2) + (1 - p.pPlay) * p.subProj ** 2;
    p.sd = p.proj > 0 ? Math.sqrt(Math.max(4, ex2 - p.proj ** 2)) : 0;
    const tags = String(p.status || "").split(/\s+/).filter(Boolean);
    const risk = tags.find(t => ["O", "OUT", "Q", "D", "GTD", "INJ", "NS"].includes(t));
    p.safety = risk || p.out ? { safe: false, reason: "Draftstars lists him as injured or out" }
      : p.pPlay >= 1 ? { safe: true, reason: "named in the XI" }
      : p.pPlay === 0 ? { safe: false, reason: "not in the XI" }
      : p.pPlay >= 0.9 ? { safe: true, reason: "a regular in this squad, very likely to play (teams not announced yet)" }
      : { safe: false, reason: `only a ${Math.round(p.pPlay * 100)}% chance of making the XI` };
  }
  return { players: out, codes, venueRel, venue: vk, strength };
}

// Actual Draftstars points in the match played on/just after a date (Cricsheet usually adds matches within a day or two).
export function actualCricket(hist, id, date) {
  if (!id) return null;
  const d0 = Date.parse(date + "T00:00:00Z") / 86400000;
  for (let i = hist.matches.length - 1; i >= 0; i--) {
    const m = hist.matches[i]; const d = Date.parse(m.d + "T00:00:00Z") / 86400000;
    if (d < d0 - 1) break;
    if (d > d0 + 1) continue;
    const r = m.r.find(x => x[0] === id); if (r) return r[16];
  }
  return null;
}
