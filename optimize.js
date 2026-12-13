// Lineup optimiser: builds an integer program and solves it with HiGHS (WebAssembly).
export const RULES = {
  classic: { label: "NBA full-night (9 players, $100k)", cap: 100000, slots: { PG: 2, SG: 2, SF: 2, PF: 2, C: 1 }, maxPerTeam: 5 },
  single: { label: "NBA single-game (Captain + 5, $75k)", cap: 75000, captainMult: 1.5, flex: 5 },
  cricket: { label: "Cricket (4 batters + 3 bowlers, $100k)", cap: 100000, slots: { BAT: 4, BOW: 3 }, maxPerTeam: 6 },
  nbl: { label: "NBL (3 guards, 3 forwards, 1 centre, $100k)", cap: 100000, slots: { GRD: 3, FWD: 3, CTR: 1 }, maxPerTeam: 5 },
  nblsingle: { label: "NBL single-game (Captain + 5, $100k)", cap: 100000, captainMult: 1.5, flex: 5 },   // NBL prices are on a $100k scale
};
export const isSingle = (type) => !!RULES[type]?.captainMult;

function lpText(objTerms, constraints, binaries) {
  const wrap = (terms) => { const out = []; for (let i = 0; i < terms.length; i += 8) out.push(" " + terms.slice(i, i + 8).join(" ")); return out.join("\n"); };
  const fmt = (c, v) => `${c >= 0 ? "+" : "-"} ${Math.abs(c).toFixed(4)} ${v}`;
  let s = "Maximize\n obj:\n" + wrap(objTerms.map(([c, v]) => fmt(c, v))) + "\nSubject To\n";
  constraints.forEach(([terms, op, rhs], i) => { s += ` c${i}:\n` + wrap(terms.map(([c, v]) => fmt(c, v))) + `\n ${op} ${rhs}\n`; });
  s += "Binary\n" + wrap(binaries) + "\nEnd\n";
  return s;
}

// players: [{name, positions, salary, proj, team, out}] ; returns up to n lineups
export function bestLineups(highs, players, type, { n = 3, minDiff = 2, locked = [], excluded = [], cap = null } = {}) {
  const R = cap ? { ...RULES[type], cap } : RULES[type];       // the salary cap read off the Draftstars page wins
  const pool = players.map((p, i) => ({ ...p, i })).filter(p => !p.out && !excluded.includes(p.name) && isFinite(p.salary) && p.proj > 0);
  const lineups = [];
  for (let k = 0; k < n; k++) {
    const res = R.captainMult ? solveSingle(highs, pool, lineups, minDiff, locked, R) : solveClassic(highs, pool, lineups, minDiff, locked, R);
    if (!res) break;
    lineups.push(res);
  }
  return lineups;
}

function solveClassic(highs, pool, previous, minDiff, locked, R) {
  const vars = [], size = Object.values(R.slots).reduce((a, b) => a + b, 0);
  pool.forEach(p => p.positions.forEach(s => { if (R.slots[s]) vars.push({ p, s, v: `x${p.i}_${s}` }); }));
  const obj = vars.map(x => [x.p.proj, x.v]);
  const cons = [];
  for (const [s, k] of Object.entries(R.slots)) cons.push([vars.filter(x => x.s === s).map(x => [1, x.v]), "=", k]);
  for (const p of pool) { const t = vars.filter(x => x.p === p).map(x => [1, x.v]); if (t.length > 1) cons.push([t, "<=", 1]); }
  cons.push([vars.map(x => [x.p.salary, x.v]), "<=", R.cap]);
  const teams = [...new Set(pool.map(p => p.team).filter(Boolean))];
  if (teams.length > 1) for (const t of teams) cons.push([vars.filter(x => x.p.team === t).map(x => [1, x.v]), "<=", R.maxPerTeam]); // Draftstars team limit
  for (const L of previous) cons.push([vars.filter(x => L.names.includes(x.p.name)).map(x => [1, x.v]), "<=", size - minDiff]);
  for (const name of locked) { const t = vars.filter(x => x.p.name === name).map(x => [1, x.v]); if (t.length) cons.push([t, "=", 1]); }
  const sol = run(highs, obj, cons, vars.map(x => x.v));
  if (!sol) return null;
  const picks = vars.filter(x => sol[x.v] > 0.5).map(x => ({ ...x.p, slot: x.s }));
  const order = Object.keys(R.slots);
  picks.sort((a, b) => order.indexOf(a.slot) - order.indexOf(b.slot));
  return summarise(picks);
}

function solveSingle(highs, pool, previous, minDiff, locked, R = RULES.single) {
  const m = R.captainMult;
  const obj = [], cons = [], bins = [];
  for (const p of pool) { obj.push([p.proj * m, `c${p.i}`], [p.proj, `f${p.i}`]); bins.push(`c${p.i}`, `f${p.i}`); cons.push([[[1, `c${p.i}`], [1, `f${p.i}`]], "<=", 1]); }
  for (const p of pool) if (p.noCaptain) cons.push([[[1, `c${p.i}`]], "=", 0]);    // e.g. minutes not locked in
  cons.push([pool.map(p => [1, `c${p.i}`]), "=", 1]);
  cons.push([pool.map(p => [1, `f${p.i}`]), "=", R.flex]);
  cons.push([pool.flatMap(p => [[p.salary * m, `c${p.i}`], [p.salary, `f${p.i}`]]), "<=", R.cap]);
  for (const L of previous) {
    // the 6 picks of the earlier lineup (its captain slot + its flex slots); a new captain counts as a change
    const capPrev = pool.find(p => p.name === L.captain);
    const terms = pool.filter(p => L.names.includes(p.name) && p !== capPrev).map(p => [1, `f${p.i}`]);
    if (capPrev) terms.push([1, `c${capPrev.i}`]);
    cons.push([terms, "<=", 6 - Math.max(1, minDiff)]);
  }
  for (const name of locked) { const p = pool.find(q => q.name === name); if (p) cons.push([[[1, `c${p.i}`], [1, `f${p.i}`]], "=", 1]); }
  const sol = run(highs, obj, cons, bins);
  if (!sol) return null;
  const picks = [];
  for (const p of pool) {
    if (sol[`c${p.i}`] > 0.5) picks.unshift({ ...p, slot: "CAPTAIN", salary: p.salary * m, proj: p.proj * m });
    else if (sol[`f${p.i}`] > 0.5) picks.push({ ...p, slot: "FLEX" });
  }
  const L = summarise(picks);
  L.captain = picks[0]?.name;
  return L;
}

function summarise(picks) {
  return { players: picks, names: picks.map(p => p.name),
           salary: picks.reduce((a, p) => a + p.salary, 0), proj: picks.reduce((a, p) => a + p.proj, 0) };
}

function run(highs, obj, cons, bins) {
  const r = highs.solve(lpText(obj, cons, bins), { time_limit: 20, mip_rel_gap: 1e-4 });
  if (r.Status !== "Optimal") return null;
  const out = {};
  for (const [k, v] of Object.entries(r.Columns)) out[k] = v.Primal;
  return out;
}
