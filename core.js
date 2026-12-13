// Core data + projection model. Pure JavaScript, runs in the browser (and in Node for testing).
// Every feature for a game uses only games played BEFORE it.

export const SCORING = { points: 1, assists: 1.5, rebounds: 1.25, turnovers: -0.5, steals: 2, blocks: 2, threes: 0.5 };
export const DD_BONUS = 1.5, TD_BONUS = 1.5;

export const DATA_URL = (season) =>
  `https://raw.githubusercontent.com/sportsdataverse/hoopR-nba-data/main/nba/player_box/parquet/player_box_${season}.parquet`;

export const COLUMNS = ["game_id", "season", "season_type", "game_date", "athlete_id", "athlete_display_name",
  "team_abbreviation", "opponent_team_abbreviation", "home_away", "athlete_position_abbreviation", "starter",
  "did_not_play", "reason", "minutes", "points", "rebounds", "assists", "steals", "blocks", "turnovers",
  "three_point_field_goals_made", "team_score", "opponent_team_score"];

export function fantasyPoints(r) {
  const s = { points: r.points, assists: r.assists, rebounds: r.rebounds, turnovers: r.turnovers,
              steals: r.steals, blocks: r.blocks, threes: r.three_point_field_goals_made };
  let f = 0;
  for (const k in SCORING) f += (Number(s[k]) || 0) * SCORING[k];
  const tens = ["points", "rebounds", "assists", "steals", "blocks"].filter(k => (Number(r[k]) || 0) >= 10).length;
  if (tens >= 2) f += DD_BONUS;
  if (tens >= 3) f += TD_BONUS;
  return f;
}

const dayNum = (d) => Math.floor(Date.parse(d + "T00:00:00Z") / 86400000);

// Convert raw parquet objects into slim rows.
export function cleanRows(raw) {
  const rows = [];
  for (const r of raw) {
    if (![2, 3, 5].includes(Number(r.season_type))) continue;
    const dnp = !!r.did_not_play;
    const min = Number(r.minutes) || 0;
    const played = !dnp && min > 0;
    const date = typeof r.game_date === "string" ? r.game_date.slice(0, 10) : new Date(r.game_date).toISOString().slice(0, 10);
    rows.push({
      gid: Number(r.game_id), season: Number(r.season), date, day: dayNum(date),
      pid: Number(r.athlete_id), name: r.athlete_display_name, team: r.team_abbreviation,
      opp: r.opponent_team_abbreviation, home: r.home_away === "home" ? 1 : 0,
      pos: (r.athlete_position_abbreviation || "F").slice(0, 1), starter: r.starter ? 1 : 0,
      dnp, injured: dnp && !/COACH/i.test(r.reason || ""), min, played,
      fpts: played ? fantasyPoints(r) : 0,
      teamPts: Number(r.team_score) || 0, oppPts: Number(r.opponent_team_score) || 0,
    });
  }
  rows.sort((a, b) => a.day - b.day || a.gid - b.gid);
  return rows;
}

// ---------- exponentially weighted average (same as pandas ewm(halflife, adjust=True)) ----------
class EWM {
  constructor(halflife) { this.d = Math.pow(0.5, 1 / halflife); this.s = 0; this.w = 0; }
  add(x) { this.s = this.s * this.d + x; this.w = this.w * this.d + 1; }
  get v() { return this.w ? this.s / this.w : NaN; }
}

export function sampleStd(a) {
  if (!a || a.length < 4) return NaN;
  const m = a.reduce((x, y) => x + y, 0) / a.length;
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1));
}

class PlayerState {
  constructor() {
    this.fpts = new EWM(5); this.mins = new EWM(4); this.fpm = new EWM(10); this.start = new EWM(5); this.minsSlow = new EWM(10);
    this.recent = [];                                   // his last 3 games this season: minutes and the final margin
    this.last5 = []; this.last10 = []; this.season = null; this.seasonSum = 0; this.seasonN = 0; this.n = 0; this.lastDay = null;
    this.team = null; this.pos = "F"; this.name = "";
    this.apps = [];                                     // his last 5 team games: played or not, minutes
    this.missStreak = 0; this.layoff = 0; this.gamesBack = 0;  // team games missed in a row; size of his last layoff; games since
  }
  snapshot(season, day) {
    const sameSeason = this.season === season;
    return {
      n: this.n, ewmF: this.fpts.v, ewmMin: this.mins.v, ewmFpm: this.fpm.v, startRate: this.start.v,
      avg5: this.last5.length ? this.last5.reduce((a, b) => a + b, 0) / this.last5.length : NaN,
      seasonAvg: sameSeason && this.seasonN ? this.seasonSum / this.seasonN : NaN,
      seasonN: sameSeason ? this.seasonN : 0,
      daysOff: this.lastDay == null ? 30 : Math.min(60, day - this.lastDay),
      last5: [...this.last5],
      std10: sampleStd(this.last10),
      recent: sameSeason ? [...this.recent] : [], usualMin: this.minsSlow.v,
      layoff: this.layoff, gamesBack: this.gamesBack, missStreak: this.missStreak,
    };
  }
  teamGame(app) {
    this.apps.push(app); if (this.apps.length > 5) this.apps.shift();
    if (!app.played) { this.missStreak++; return; }
    // A layoff is 4+ team games missed in a row. For a player's first game with a new team, his old team's missed
    // games were dropped, so judge by the gap instead: 12+ days in-season (an NBA team plays every ~2.2 days)
    const gap = this.lastPlayed != null ? app.day - this.lastPlayed : 0;
    this.lastPlayed = app.day;
    const daysOut = app.newTeam && gap >= 12 && gap <= 120 ? Math.round(gap / 2.2) : 0;
    if (this.missStreak >= 4 || daysOut >= 4) { this.layoff = Math.max(this.missStreak, daysOut); this.gamesBack = 1; }
    else if (this.gamesBack) { this.gamesBack++; if (this.gamesBack > 10) { this.gamesBack = 0; this.layoff = 0; } }
    this.missStreak = 0;
  }
  update(r) {
    this.fpts.add(r.fpts); this.mins.add(r.min); this.minsSlow.add(r.min);
    if (this.season !== r.season) this.recent = [];
    this.recent.push({ min: r.min, margin: r.teamPts - r.oppPts, opp: r.opp, date: r.date }); if (this.recent.length > 3) this.recent.shift(); this.fpm.add(r.fpts / Math.max(r.min, 1)); this.start.add(r.starter);
    this.last5.push(r.fpts); if (this.last5.length > 5) this.last5.shift();
    this.last10.push(r.fpts); if (this.last10.length > 10) this.last10.shift();
    if (this.season !== r.season) { this.season = r.season; this.seasonSum = 0; this.seasonN = 0; }
    this.seasonSum += r.fpts; this.seasonN += 1; this.n += 1; this.lastDay = r.day;
  }
}

// Rolling team context: fantasy points allowed to each position group, scoring environment, rest.
class TeamState {
  constructor() { this.allowed = { G: [], F: [], C: [] }; this.total = []; this.margin = []; this.pf = []; this.pa = []; this.lastDay = null; }
  snapshot(day) {
    const m = (a) => a.length >= 3 ? a.reduce((x, y) => x + y, 0) / a.length : NaN;
    return { allowG: m(this.allowed.G), allowF: m(this.allowed.F), allowC: m(this.allowed.C), total: m(this.total),
             margin: m(this.margin), pf: m(this.pf), pa: m(this.pa),
             rest: this.lastDay == null ? 3 : Math.min(5, day - this.lastDay) };
  }
  update(day, allowed, total, margin, pf, pa) {
    for (const k of ["G", "F", "C"]) { this.allowed[k].push(allowed[k]); if (this.allowed[k].length > 15) this.allowed[k].shift(); }
    for (const [a, v] of [[this.total, total], [this.margin, margin], [this.pf, pf], [this.pa, pa]]) { a.push(v); if (a.length > 15) a.shift(); }
    this.lastDay = day;
  }
}

// League-wide averages by season (for turning team numbers into "easier/harder than average")
function leagueAverages(rows) {
  const acc = {};
  const games = new Map();
  for (const r of rows) {
    if (!r.played) continue;
    const k = r.gid + "|" + r.opp;                    // fpts allowed BY r.opp
    if (!games.has(k)) games.set(k, { season: r.season, G: 0, F: 0, C: 0, total: r.teamPts + r.oppPts });
    games.get(k)[r.pos] += r.fpts;
  }
  for (const g of games.values()) {
    const a = acc[g.season] || (acc[g.season] = { G: 0, F: 0, C: 0, total: 0, n: 0 });
    a.G += g.G; a.F += g.F; a.C += g.C; a.total += g.total; a.n += 1;
  }
  for (const s in acc) { const a = acc[s]; for (const k of ["G", "F", "C", "total"]) a[k] /= a.n; }
  return { bySeason: acc, games };
}

// Walk through history once. Produces feature rows for every past player-game and the final states.
export function buildHistory(rows, opts = {}) {
  const countAbsent = opts.countAbsent ?? true;
  const players = new Map(), teams = new Map();
  const { bySeason: league, games: allowedGames } = leagueAverages(rows);
  const prevSeason = new Map();                       // pid|season -> average of previous season
  { const agg = new Map();
    for (const r of rows) if (r.played) { const k = r.pid + "|" + r.season; const a = agg.get(k) || [0, 0]; a[0] += r.fpts; a[1]++; agg.set(k, a); }
    for (const [k, [s, n]] of agg) { const [pid, season] = k.split("|"); prevSeason.set(pid + "|" + (Number(season) + 1), s / n); }
  }
  const ps = (pid) => players.get(pid) || (players.set(pid, new PlayerState()), players.get(pid));
  const roster = new Map();                           // team -> players last seen with them
  const ts = (t) => teams.get(t) || (teams.set(t, new TeamState()), teams.get(t));

  const feats = [];
  const games = new Map();                            // pid -> [{date, fpts, played}] for checking results later
  for (const r of rows) { if (!games.has(r.pid)) games.set(r.pid, []); games.get(r.pid).push({ date: r.date, fpts: r.fpts, played: r.played }); }
  let i = 0;
  while (i < rows.length) {                           // process one day at a time
    const day = rows[i].day; let j = i;
    while (j < rows.length && rows[j].day === day) j++;
    const todays = rows.slice(i, j);
    // team snapshots before today's games
    const teamSnap = new Map();
    for (const r of todays) for (const t of [r.team, r.opp]) if (!teamSnap.has(t)) teamSnap.set(t, ts(t).snapshot(day));
    // player snapshots before today's games
    const snaps = todays.map(r => ps(r.pid).snapshot(r.season, day));
    // minutes missing from each team tonight (teammates ruled out who had been playing)
    const missing = new Map();
    todays.forEach((r, k) => {
      const s = snaps[k];
      if (r.dnp && s.daysOff <= 21 && s.ewmMin >= 12) missing.set(r.gid + "|" + r.team, (missing.get(r.gid + "|" + r.team) || 0) + s.ewmMin);
    });
    // ...including teammates who are left out of the box score altogether (usually injured), as on a Draftstars "O" tag
    if (countAbsent) {
      const inBox = new Set(todays.map(r => r.pid)), gameOf = new Map();
      for (const r of todays) if (!gameOf.has(r.team)) gameOf.set(r.team, r.gid);
      for (const [t, gid] of gameOf) for (const pid of roster.get(t) || []) {
        if (inBox.has(pid)) continue;
        const s = players.get(pid)?.snapshot(todays[0].season, day);
        if (s && s.daysOff <= 21 && s.ewmMin >= 12) missing.set(gid + "|" + t, (missing.get(gid + "|" + t) || 0) + s.ewmMin);
      }
    }
    todays.forEach((r, k) => {
      feats.push(makeFeatureRow({
        snap: snaps[k], team: teamSnap.get(r.team), opp: teamSnap.get(r.opp), league: league[r.season] || league[r.season - 1],
        prevAvg: prevSeason.get(r.pid + "|" + r.season), pos: r.pos, home: r.home,
        starter: r.starter, missing: missing.get(r.gid + "|" + r.team) || 0,
      }, { ...r, histN: snaps[k].n }));
      if (opts.keepApps) { const p = players.get(r.pid); feats[feats.length - 1].pre = { apps: p ? [...p.apps] : [], layoff: p?.layoff ?? 0, gamesBack: p?.gamesBack ?? 0, md: minutesDown(snaps[k], (opts.gameMinutes || 48) / 48) }; }
    });
    // update states with today's results
    const here = new Set();
    for (const r of todays) {
      if (r.played) ps(r.pid).update(r);
      const p = ps(r.pid);
      if (p.team !== r.team) {
        roster.get(p.team)?.delete(r.pid); if (!roster.has(r.team)) roster.set(r.team, new Set()); roster.get(r.team).add(r.pid);
        // traded: the old team's games after he left aren't games he missed
        if (p.team != null) { while (p.apps.length && p.apps[p.apps.length - 1].absent) p.apps.pop(); p.missStreak = 0; p.newTeam = true; }
      }
      p.team = r.team; p.pos = r.pos; p.name = r.name;
      p.teamGame({ played: r.played, min: r.min, injured: r.injured, day: r.day, newTeam: p.newTeam }); here.add(r.pid); p.newTeam = false;
    }
    // Injured and inactive players are often left out of the box score entirely. Count those team games as missed,
    // so a player coming back from weeks out doesn't look like he "played 5 of his last 5".
    for (const t of new Set(todays.map(r => r.team))) for (const pid of roster.get(t) || []) {
      if (here.has(pid)) continue;
      const p = players.get(pid); if (!p || p.lastDay == null || day - p.lastDay > 120) continue;
      p.teamGame({ played: false, min: 0, injured: true, absent: true, day });
    }
    const tg = new Map();
    for (const r of todays) if (!tg.has(r.gid + "|" + r.team)) tg.set(r.gid + "|" + r.team, r);
    for (const [k, r] of tg) {
      const a = allowedGames.get(k) || { G: 0, F: 0, C: 0 };
      ts(r.team).update(day, a, r.teamPts + r.oppPts, r.teamPts - r.oppPts, r.teamPts, r.oppPts);
    }
    i = j;
  }
  return { feats, players, teams, league, prevSeason, games };
}

// One feature row. `out` holds the target/labels for history rows.
export function makeFeatureRow(ctx, out = {}) {
  const s = ctx.snap, L = ctx.league || { G: 75, F: 75, C: 45, total: 225 };
  const ewmF = isFinite(s.ewmF) ? s.ewmF : (ctx.prevAvg ?? 8);
  const seasonAvg = isFinite(s.seasonAvg) ? s.seasonAvg : (ctx.prevAvg ?? ewmF);
  const prevAvg = ctx.prevAvg ?? seasonAvg;
  const avg5 = isFinite(s.avg5) ? s.avg5 : ewmF;
  const ewmMin = isFinite(s.ewmMin) ? s.ewmMin : 15;
  const fpm = isFinite(s.ewmFpm) ? s.ewmFpm : ewmF / Math.max(ewmMin, 1);
  const startRate = isFinite(s.startRate) ? s.startRate : 0.3;
  const pos = ctx.pos in L ? ctx.pos : "F";
  const oppAllow = ctx.opp && isFinite(ctx.opp["allow" + pos]) ? ctx.opp["allow" + pos] / L[pos] : 1;
  const pace = ctx.team && ctx.opp && isFinite(ctx.team.total) && isFinite(ctx.opp.total)
    ? (ctx.team.total + ctx.opp.total) / 2 / L.total : 1;
  const home = ctx.home == null ? 0.5 : ctx.home;
  const b2b = ctx.team && ctx.team.rest <= 1 ? 1 : 0;
  const starter = ctx.starter == null ? startRate : ctx.starter;
  const seasonW = Math.min(s.seasonN, 20) / 20;      // how much to trust this season vs last
  // Team strength from each side's last 15 results: expected winning margin (like a bookmaker's line, with
  // 1.5 points for home court) and this team's expected share of the game's points.
  const T = ctx.team, O = ctx.opp;
  const margin = T && O && isFinite(T.margin) && isFinite(O.margin) ? (T.margin - O.margin) / 2 + (home - 0.5) * 3 : 0;
  const tp = T && O ? (T.pf + O.pa) / 2 : NaN, op = T && O ? (O.pf + T.pa) / 2 : NaN;
  const share = isFinite(tp) && isFinite(op) && tp + op > 0 ? tp / (tp + op) - 0.5 : 0;
  const x = [
    ewmF, avg5, seasonAvg, prevAvg, seasonW * seasonAvg + (1 - seasonW) * prevAvg,
    ewmMin, fpm * ewmMin,
    (oppAllow - 1) * ewmF,                            // matchup vs this position
    (pace - 1) * ewmF,                                // fast/slow game
    (home - 0.5) * ewmF, home - 0.5,                  // home advantage
    b2b * ewmF, b2b,                                  // second night of back-to-back
    ctx.missing * fpm, ctx.missing / 48,              // teammates out -> more minutes/usage
    (starter - startRate) * fpm * 10, starter,        // promoted to / dropped from starting lineup
    s.daysOff > 10 ? ewmF : 0,                        // returning from a long absence
    s.n < 5 ? 1 : 0, Math.min(s.n, 82) / 82,
    margin * ewmF / 10,                               // on the stronger team (more points to go round)
    Math.abs(margin) * ewmF * starter / 10,           // mismatch: blowout minutes for starters
    Math.abs(margin) * ewmF * (1 - starter) / 10,     // ...and for the bench
    share * ewmF,                                     // this team's share of the expected scoring
  ];
  return { x, ...out, oppAllow, pace, home, b2b, missing: ctx.missing, starter, ewmMin, seasonAvg, sd10: s.std10, margin };
}
export const ADJUSTMENTS = { matchup: [7], pace: [8], home: [9, 10], rest: [11, 12], injuries: [13, 14], role: [15], strength: [20, 21, 22, 23] };
export const FEATURE_NAMES = ["recent form", "last 5 avg", "season avg", "last season avg", "blended avg",
  "minutes", "points per min x mins", "matchup", "game pace", "home x form", "home", "back-to-back x form",
  "back-to-back", "teammates out x rate", "teammates out", "lineup change", "starter", "returning", "new player", "experience",
  "team strength x form", "mismatch x starter", "mismatch x bench", "team share of scoring"];

// Expected winning margin for `team` against `opp` (positive = favoured), from recent results.
export function expectedMargin(hist, team, opp, homeTeam, day) {
  const T = hist.teams.get(team)?.snapshot(day), O = hist.teams.get(opp)?.snapshot(day);
  if (!T || !O || !isFinite(T.margin) || !isFinite(O.margin)) return null;
  return (T.margin - O.margin) / 2 + (homeTeam == null ? 0 : homeTeam === team ? 1.5 : -1.5);
}

// ---------- ridge regression (closed form) ----------
export function fitRidge(X, y, lambda = 1.0) {
  const n = X.length, p = X[0].length;
  const mu = new Array(p).fill(0), sd = new Array(p).fill(0);
  for (const r of X) for (let k = 0; k < p; k++) mu[k] += r[k] / n;
  for (const r of X) for (let k = 0; k < p; k++) sd[k] += (r[k] - mu[k]) ** 2 / n;
  for (let k = 0; k < p; k++) sd[k] = Math.sqrt(sd[k]) || 1;
  const ymu = y.reduce((a, b) => a + b, 0) / n;
  const A = Array.from({ length: p }, () => new Array(p).fill(0)), b = new Array(p).fill(0);
  const z = new Array(p);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < p; k++) z[k] = (X[i][k] - mu[k]) / sd[k];
    const yi = y[i] - ymu;
    for (let a = 0; a < p; a++) { b[a] += z[a] * yi; const za = z[a]; const Aa = A[a]; for (let c = a; c < p; c++) Aa[c] += za * z[c]; }
  }
  for (let a = 0; a < p; a++) { for (let c = 0; c < a; c++) A[a][c] = A[c][a]; A[a][a] += lambda * n * 1e-3; }
  const w = solve(A, b);
  const model = { mu, sd, w, ymu, predict(x) { let s = ymu; for (let k = 0; k < p; k++) s += w[k] * (x[k] - mu[k]) / sd[k]; return Math.max(0, s); } };
  // Each adjustment feature is 0 for a "neutral" game, so its effect is its weight x its value.
  model.explain = (x) => {
    const parts = {};
    let raw = ymu; for (let k = 0; k < p; k++) raw += w[k] * (x[k] - mu[k]) / sd[k];
    let adj = 0;
    for (const [name, idx] of Object.entries(ADJUSTMENTS)) {
      parts[name] = idx.reduce((a, k) => a + w[k] * x[k] / sd[k], 0); adj += parts[name];
    }
    return { base: raw - adj, parts, total: Math.max(0, raw) };
  };
  return model;
}
function solve(A, b) {                                // Gaussian elimination with partial pivoting
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / M[r][r]; }
  return x;
}

export function trainModel(feats, fromDay = -Infinity, toDay = Infinity) {
  const X = [], y = [], sd10 = [];
  for (const f of feats) if (f.played && f.day >= fromDay && f.day < toDay && f.histN >= 1) { X.push(f.x); y.push(f.fpts); sd10.push(f.sd10); }
  const m = fitRidge(X, y, 1.0);
  m.sdOf = fitSpread(X.map(x => m.predict(x)), y, sd10);
  return m;
}

// How far a player's score typically lands from his projection: blends the model's usual miss at that
// projection with how much this particular player's scores have swung over his last 10 games.
export function fitSpread(pred, y, ownSd) {
  const rows = [], t = [];
  const meanOwn = ownSd.filter(isFinite).reduce((a, b) => a + b, 0) / Math.max(1, ownSd.filter(isFinite).length);
  for (let i = 0; i < pred.length; i++) {
    const o = isFinite(ownSd[i]) ? ownSd[i] : meanOwn;
    rows.push([1, pred[i], o]); t.push(Math.abs(y[i] - pred[i]) * 1.2533);   // mean |miss| -> standard deviation
  }
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
  for (let i = 0; i < rows.length; i++) for (let a = 0; a < 3; a++) { b[a] += rows[i][a] * t[i]; for (let c = 0; c < 3; c++) A[a][c] += rows[i][a] * rows[i][c]; }
  const w = solve(A, b);
  return (proj, own) => Math.max(2, w[0] + w[1] * proj + w[2] * (isFinite(own) ? own : meanOwn));
}

// ---------- name matching ----------
export function normName(s) {
  return String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/-/g, " ").replace(/[^a-z ]/g, "").replace(/\b(jr|sr|ii|iii|iv|v)\b/g, "").split(/\s+/).filter(Boolean).join(" ");
}
export const TEAM_ALIASES = { GSW: "GS", NYK: "NY", SAS: "SA", NOP: "NO", NOR: "NO", UTA: "UTAH", WAS: "WSH",
  PHO: "PHX", BRK: "BKN", CHO: "CHA" };
// Full names (Draftstars' Player CSV uses these) -> ESPN codes; also matches on nickname alone ("Nuggets")
const NBA_NAMES = { "ATLANTA HAWKS": "ATL", "BOSTON CELTICS": "BOS", "BROOKLYN NETS": "BKN", "CHARLOTTE HORNETS": "CHA",
  "CHICAGO BULLS": "CHI", "CLEVELAND CAVALIERS": "CLE", "DALLAS MAVERICKS": "DAL", "DENVER NUGGETS": "DEN", "DETROIT PISTONS": "DET",
  "GOLDEN STATE WARRIORS": "GS", "HOUSTON ROCKETS": "HOU", "INDIANA PACERS": "IND", "LA CLIPPERS": "LAC", "LOS ANGELES CLIPPERS": "LAC",
  "LOS ANGELES LAKERS": "LAL", "LA LAKERS": "LAL", "MEMPHIS GRIZZLIES": "MEM", "MIAMI HEAT": "MIA", "MILWAUKEE BUCKS": "MIL",
  "MINNESOTA TIMBERWOLVES": "MIN", "NEW ORLEANS PELICANS": "NO", "NEW YORK KNICKS": "NY", "OKLAHOMA CITY THUNDER": "OKC",
  "ORLANDO MAGIC": "ORL", "PHILADELPHIA 76ERS": "PHI", "PHOENIX SUNS": "PHX", "PORTLAND TRAIL BLAZERS": "POR",
  "SACRAMENTO KINGS": "SAC", "SAN ANTONIO SPURS": "SA", "TORONTO RAPTORS": "TOR", "UTAH JAZZ": "UTAH", "WASHINGTON WIZARDS": "WSH" };
const NBA_NICK = Object.fromEntries(Object.entries(NBA_NAMES).map(([n, c]) => [n.split(" ").slice(-1)[0], c]));
NBA_NICK.BLAZERS = "POR"; NBA_NICK["76ERS"] = "PHI";
// NBL and BBL full names come first, so "Sydney Kings" isn't read as Sacramento or "Sydney Thunder" as Oklahoma City
const OTHER_LEAGUES = { "ADELAIDE 36ERS": "ADL", "BRISBANE BULLETS": "BRI", "CAIRNS TAIPANS": "CNS", "ILLAWARRA HAWKS": "ILL",
  "MELBOURNE UNITED": "MEL", "NEW ZEALAND BREAKERS": "NZL", "NZ BREAKERS": "NZL", "PERTH WILDCATS": "PER",
  "SOUTH EAST MELBOURNE PHOENIX": "SEM", "S.E. MELBOURNE PHOENIX": "SEM", "SE MELBOURNE PHOENIX": "SEM", "SYDNEY KINGS": "SYD", "TASMANIA JACKJUMPERS": "TAS",
  CAI: "CNS", NZB: "NZL", NZ: "NZL", BNE: "BRI", TJJ: "TAS", SEMP: "SEM",
  "ADELAIDE STRIKERS": "ADS", "BRISBANE HEAT": "BRH", "HOBART HURRICANES": "HBH", "MELBOURNE RENEGADES": "MLR",
  "MELBOURNE STARS": "MLS", "PERTH SCORCHERS": "PER", "SYDNEY SIXERS": "SYS", "SYDNEY THUNDER": "SYT" };
export const NBL_CODES = new Set(["ADL", "BRI", "CNS", "ILL", "MEL", "NZL", "PER", "SEM", "SYD", "TAS"]);
export const normTeam = (t) => {
  t = String(t || "").trim().toUpperCase().replace(/\s+/g, " ");
  if (OTHER_LEAGUES[t]) return OTHER_LEAGUES[t];
  if (TEAM_ALIASES[t]) return TEAM_ALIASES[t];
  if (NBA_NAMES[t]) return NBA_NAMES[t];
  if (t.includes(" ") && NBA_NICK[t.split(" ").slice(-1)[0]]) return NBA_NICK[t.split(" ").slice(-1)[0]];
  return NBA_NICK[t] || t;
};

// Project tonight's slate. slate players: {name, positions, salary, status, game:{away, home}, team?, dsAvg?, dsForm?}
export function projectSlate(slatePlayers, hist, model, todayStr) {
  const day = dayNum(todayStr);
  const byName = new Map();
  for (const [pid, p] of hist.players) {
    const k = normName(p.name);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(pid);
  }
  const seasonNow = Math.max(...[...hist.players.values()].map(p => p.season || 0));
  // find each slate player in history
  const matched = slatePlayers.map(sp => {
    const ids = byName.get(normName(sp.name)) || [];
    const gameTeams = [sp.game.away, sp.game.home];
    let pid = ids.find(id => gameTeams.includes(hist.players.get(id).team)) ?? ids[0];
    const p = pid != null ? hist.players.get(pid) : null;
    let team = sp.team || (p && gameTeams.includes(p.team) ? p.team : null);
    const opp = team ? (team === sp.game.home ? sp.game.away : sp.game.home) : null;
    return { sp, pid, p, team, opp };
  });
  // how each team defends each position tonight (1 = gives up the most)
  const ranks = {};
  for (const pos of ["G", "F", "C"]) {
    const vals = [...hist.teams.entries()].filter(([, ts]) => ts.lastDay != null && day - ts.lastDay <= 30 && ts.total.length >= 10)
      .map(([t, ts]) => [t, ts.snapshot(day)["allow" + pos]]).filter(([, v]) => isFinite(v));
    vals.sort((a, b) => b[1] - a[1]);
    ranks[pos] = { n: vals.length, of: Object.fromEntries(vals.map(([t], i) => [t, i + 1])) };
  }
  // teammates ruled out tonight
  const missing = new Map(), lineupsKnown = new Set(), outNames = new Map();
  for (const m of matched) {
    if (!m.p || !m.team) continue;
    if (/(^|\s)(S|ES)(\s|$)/.test(m.sp.status)) lineupsKnown.add(m.team);
    if (m.sp.out) {
      const s = m.p.snapshot(seasonNow, day);
      if (s.daysOff <= 21 && s.ewmMin >= 12) {
        missing.set(m.team, (missing.get(m.team) || 0) + s.ewmMin);
        if (!outNames.has(m.team)) outNames.set(m.team, []);
        outNames.get(m.team).push({ name: m.sp.name, mins: s.ewmMin });
      }
    }
  }
  return matched.map(({ sp, pid, p, team, opp }) => {
    let proj, f = null, note = "", info = null;
    if (p && p.n >= 1) {
      const snap = p.snapshot(seasonNow, day);
      const starter = /(^|\s)(S|ES)(\s|$)/.test(sp.status) ? 1 : (team && lineupsKnown.has(team) ? 0 : null);
      f = makeFeatureRow({
        snap, team: team ? hist.teams.get(team)?.snapshot(day) : null, opp: opp ? hist.teams.get(opp)?.snapshot(day) : null,
        league: hist.league[seasonNow], prevAvg: hist.prevSeason.get(pid + "|" + seasonNow),
        pos: p.pos, home: team && !sp.game.homeUnknown ? (team === sp.game.home ? 1 : 0) : null, starter,
        missing: team ? (missing.get(team) || 0) : 0,
      });
      proj = model.predict(f.x);
      const pos = p.pos in ranks ? p.pos : "F";
      info = { snap, pos, prevAvg: hist.prevSeason.get(pid + "|" + seasonNow),
               oppRank: opp ? ranks[pos].of[opp] : null, rankN: ranks[pos].n,
               teamOut: team ? (outNames.get(team) || []) : [], explain: model.explain(f.x), minutesDown: minutesDown(snap, (hist.gameMinutes || 48) / 48),
               starterSource: /(^|\s)S(\s|$)/.test(sp.status) ? "confirmed" : /(^|\s)ES(\s|$)/.test(sp.status) ? "expected" : (team && lineupsKnown.has(team) ? "bench" : "unknown") };
      if (!team) note = "team not matched";
    } else {
      proj = isFinite(sp.dsForm) && isFinite(sp.dsAvg) ? 0.5 * sp.dsAvg + 0.5 * sp.dsForm : (sp.dsAvg || 0);
      note = `no ${hist.leagueName || "NBA"} history found - using Draftstars average`;
    }
    if (sp.out) proj = 0;
    const safety = nbaSafety(sp, p, day, (hist.gameMinutes || 48) / 48, hist.maxGap || 10);
    const sd = sp.out ? 0 : model.sdOf(proj, f?.sd10);
    const scale = (hist.gameMinutes || 48) / 48;
    const core = p ? coreCheck({ apps: p.apps, layoff: p.layoff, gamesBack: p.gamesBack, md: info?.minutesDown }, scale) : { ok: false, reason: "no recent games on record" };
    // recent availability, for the pre-entry check: minutes per game played over his team's last 5, games missed, layoff
    const pl = p ? p.apps.filter(a => a.played) : [];
    const avail = p ? { minPlayed: pl.length ? pl.reduce((a, x) => a + x.min, 0) / pl.length : 0, missed: p.apps.length - pl.length, games: p.apps.length,
                        back: p.missStreak >= 4 ? { layoff: p.missStreak, gamesBack: 0 } : p.layoff >= 4 && p.gamesBack >= 1 && p.gamesBack <= 5 ? { layoff: p.layoff, gamesBack: p.gamesBack } : null, scale } : null;
    return { ...sp, pid, team: team || "", opp: opp || "", proj, sd, f, note, info, safety, core, avail };
  });
}

// ---------- minutes trend (shown as a warning, not used to change projections) ----------
// Flags a player whose last one or two games were well below his usual minutes. Tested on the 2025-26 season and
// this season: such players score a little below projection on average, but leaving them out or marking them down
// picked worse lineups (most bounce back), so Tip-Off shows the sign and leaves the call to you.
export function minutesDown(snap, scale = 1) {       // scale: game length vs 48 minutes (NBL games are 40)
  const r = snap.recent, usual = snap.usualMin;
  if (!r || r.length < 2 || !isFinite(usual) || usual < 15 * scale) return null;
  const last = r[r.length - 1], prev = r[r.length - 2];
  const two = (last.min + prev.min) / 2;
  if (!(two <= usual - 6 * scale || last.min <= usual - 9 * scale)) return null;
  const games = (two <= usual - 6 * scale ? [prev, last] : [last]).map(g => ({ min: Math.round(g.min), margin: g.margin, opp: g.opp, date: g.date }));
  return { usual: Math.round(usual), games, blowout: games.every(g => Math.abs(g.margin) >= 20) };
}

// ---------- "Safe picks only": is this player very likely to play real minutes tonight? ----------
export const RISK_TAGS = ["O", "OUT", "Q", "D", "GTD", "DTD", "P", "INJ", "NS"];
const TAG_WORD = { O: "ruled out", OUT: "ruled out", Q: "questionable", D: "doubtful", GTD: "a game-time decision", DTD: "day-to-day",
                   P: "probable (carrying an injury)", INJ: "injured", NS: "not starting / uncertain" };
export const SAFE_MIN = 16;                             // minutes per team game over his last 5
export function nbaSafety(sp, p, day, scale = 1, maxGap = 10) {   // maxGap: days since his team's last game (NBL has bye rounds)
  const tags = String(sp.status || "").split(/\s+/).filter(Boolean);
  const risk = tags.find(t => RISK_TAGS.includes(t));
  if (risk || sp.out) return { safe: false, reason: `Draftstars lists him as ${TAG_WORD[risk] || "out"}` };
  const starter = tags.includes("S") || tags.includes("ES");
  // First three games back after missing 4+ team games: minutes are often limited. Tested on 2025-26 and this season,
  // regulars in this spot played under 15 minutes twice as often (15% vs 7%) and had a 15-point-short night 18% of the
  // time vs 11%. Applies even when Draftstars has him starting.
  // About to play his first game after missing 4+ in a row (a "starting" tag doesn't make that safe)
  if (p && p.missStreak >= 4) return { safe: false, reason: `would be his first game back after missing ${p.missStreak} in a row` };
  if (p && p.layoff >= 4 && p.gamesBack >= 1 && p.gamesBack <= 3)
    return { safe: false, reason: `only ${p.gamesBack} game${p.gamesBack > 1 ? "s" : ""} back after missing ${p.layoff} in a row, so his minutes may be limited` };
  if (!p || !p.apps?.length) return starter ? { safe: true, reason: "Draftstars has him starting" } : { safe: false, reason: "no recent games on record" };
  const apps = p.apps, played = apps.filter(a => a.played).length;
  const minPerGame = apps.reduce((a, x) => a + (x.played ? x.min : 0), 0) / apps.length;
  const lastDay = apps[apps.length - 1].day, gap = day - lastDay;
  const summary = `played ${played} of his last ${apps.length} games, ${Math.round(minPerGame)} minutes a game`;
  if (starter) {
    // Starting isn't enough on its own: some starters (often bigs) only play 10-15 minutes
    const pl = apps.filter(a => a.played), perPlayed = pl.length ? pl.reduce((a, x) => a + x.min, 0) / pl.length : 0;
    if (pl.length && perPlayed < SAFE_MIN * scale) return { safe: false, reason: `Draftstars has him starting, but he's only playing ${Math.round(perPlayed)} minutes a game`, summary };
    return { safe: true, reason: `Draftstars has him ${tags.includes("S") ? "starting" : "expected to start"}; ${summary}`, summary };
  }
  if (gap > maxGap) return { safe: false, reason: `hasn't played for ${gap} days, so his minutes are uncertain`, summary };
  if (!apps[apps.length - 1].played) return { safe: false, reason: `didn't play in his team's last game (${summary})`, summary };
  if (played < apps.length - 1) return { safe: false, reason: `missed ${apps.length - played} of his team's last ${apps.length} games`, summary };
  if (minPerGame < SAFE_MIN * scale) return { safe: false, reason: `only ${Math.round(minPerGame)} minutes a game lately, so a DNP is a real risk`, summary };
  return { safe: true, reason: summary, summary };
}

// ---------- core players: the ones you pay up for must be locked into big minutes ----------
// Played every one of his team's last 5 games, averaged 25+ minutes (scaled for 40-minute NBL games), had no game
// under 20 in his last 3, no Minutes down warning and isn't in his first 5 games back from a layoff.
export const CORE_MIN = 25, CORE_FLOOR = 20;
export function coreCheck(q, scale = 1) {
  const apps = q?.apps || [];
  if (apps.length < 3) return { ok: false, reason: "not enough recent games to trust his minutes" };
  const missed = apps.filter(a => !a.played).length;
  if (missed) return { ok: false, reason: `missed ${missed} of his team's last ${apps.length} games`, missedOnly: true };
  const avg = apps.reduce((a, x) => a + x.min, 0) / apps.length;
  if (avg < CORE_MIN * scale) return { ok: false, reason: `averaging ${Math.round(avg)} minutes lately, under ${Math.round(CORE_MIN * scale)}` };
  const short = apps.slice(-3).find(a => a.min < CORE_FLOOR * scale);
  if (short) return { ok: false, reason: `played only ${Math.round(short.min)} minutes in one of his last 3 games` };
  if (q.md) return { ok: false, reason: "his minutes have dropped lately" };
  if (q.layoff >= 4 && q.gamesBack >= 1 && q.gamesBack <= 5) return { ok: false, reason: `only ${q.gamesBack} games back from a layoff` };
  return { ok: true, reason: `${Math.round(avg)} minutes a game, every game` };
}

// Actual Draftstars points for a player on (or just after) a date, once the stats are in. null = not played yet / no stats.
export function actualNba(hist, pid, date) {
  const g = hist.games.get(pid); if (!g) return null;
  const d0 = dayNum(date);
  const hit = g.find(x => { const d = dayNum(x.date); return d >= d0 && d <= d0 + 1; });
  return hit ? hit.fpts : null;
}
export const latestNbaDate = (hist) => { let m = ""; for (const g of hist.games.values()) { const d = g[g.length - 1].date; if (d > m) m = d; } return m; };
