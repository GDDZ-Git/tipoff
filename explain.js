// Turns a projection into plain-English reasons.
const POS_WORD = { G: "guards", F: "forwards", C: "centres" };
const fmt1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
const signed = (v) => (v >= 0 ? "+" : "−") + fmt1(Math.abs(v));
const money = (v) => "$" + Math.round(v).toLocaleString("en-AU");
const avg = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;

export function valueRanks(slate) {
  const pool = slate.proj.filter(p => !p.out && p.proj >= 10 && p.salary > 0);
  pool.sort((a, b) => b.proj / b.salary - a.proj / a.salary);
  const r = new Map(); pool.forEach((p, i) => r.set(p.name, i + 1));
  return { rank: r, n: pool.length };
}

const PART_LABEL = { matchup: "Matchup", pace: "Game pace", home: "Home / away", rest: "Rest", injuries: "Injured teammates", role: "Starting role", strength: "Team strength" };

// Factor list for the bar chart.
export function factors(p) {
  if (!p.info) return [];
  const e = p.info.explain;
  return [{ key: "base", label: "Form and role", value: e.base, base: true },
    ...Object.entries(e.parts).filter(([, v]) => Math.abs(v) >= 0.05).map(([k, v]) => ({ key: k, label: PART_LABEL[k], value: v }))];
}

// One-line reason shown under each player in a lineup.
export function shortReason(p, slate, ranks, isCaptain) {
  const bits = [];
  const vr = ranks.rank.get(p.name);
  if (isCaptain) bits.push("1.5× points as captain");
  if (p.coreWarn) bits.push(`minutes not locked in: ${p.coreWarn}`);
  const md = p.info?.minutesDown;
  if (md && !p.coreWarn) bits.push(`minutes down: ${md.games.map(g => g.min).join(" and ")} vs his usual ${md.usual}`);
  if (vr && vr <= 5) bits.push(`#${vr} value on the slate`);
  if (p.info) {
    const parts = Object.entries(p.info.explain.parts).sort((a, b) => b[1] - a[1]);
    for (const [k, v] of parts.slice(0, 2)) {
      if (v < 0.4) break;
      if (k === "injuries") bits.push(`teammates out ${signed(v)}`);
      if (k === "matchup") bits.push(`soft matchup ${signed(v)}`);
      if (k === "home") bits.push(`home court ${signed(v)}`);
      if (k === "pace") bits.push(`fast game ${signed(v)}`);
      if (k === "role") bits.push(`moved into the starting five ${signed(v)}`);
      if (k === "strength") bits.push(`stronger team ${signed(v)}`);
    }
    const a5 = avg(p.info.snap.last5), sa = p.info.snap.seasonAvg;
    if (isFinite(a5) && isFinite(sa) && a5 > sa * 1.15 && bits.length < 3) bits.push(`hot: ${fmt1(a5)} over the last 5`);
  } else if (p.note) bits.push(p.note);
  if (!bits.length) bits.push(`${fmt1(p.proj / p.salary * 1000)} pts per $1k`);
  const t = bits.slice(0, 3).join(", ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// Best swap for a player within this lineup's remaining cap (shows the pick wasn't arbitrary).
export function bestSwap(p, lineup, slate, cap) {
  const inLineup = new Set(lineup.names);
  const room = cap - lineup.salary;
  const mult = p.slot === "CAPTAIN" ? 1.5 : 1;
  const base = slate.proj.find(q => q.name === p.name);
  const budget = (base?.salary ?? p.salary) * mult + room;
  let best = null;
  for (const q of slate.proj) {
    if (q.out || inLineup.has(q.name) || slate.excluded.includes(q.name) || !(q.proj > 0)) continue;
    if (slate.type === "classic" && !q.positions.includes(p.slot)) continue;
    if (q.salary * mult > budget) continue;
    if (!best || q.proj > best.proj) best = q;
  }
  return best ? { name: best.name, proj: best.proj * mult, salary: best.salary * mult } : null;
}

// Full rundown for the player panel.
export function rundown(p, slate, ranks, lineup, cap) {
  const out = [];
  const isCap = p.slot === "CAPTAIN";
  const proj = isCap ? p.proj : p.proj, sal = p.salary;
  const vr = ranks.rank.get(p.name);
  out.push(`Projected <b>${fmt1(proj)}</b> points for <b>${money(sal)}</b>, which is ${fmt1(proj / sal * 1000)} points per $1,000` +
    (vr && !isCap ? `, the <b>#${vr}</b> value of ${ranks.n} playable players tonight.` : "."));
  if (isCap) out.push(`As captain he scores 1.5× (and costs 1.5×). Putting the captaincy on him adds more projected points than on anyone else this lineup could afford.`);
  if (!p.info) { out.push(p.note || "No history found for him, so this uses Draftstars' own average."); return out; }
  const s = p.info.snap, e = p.info.explain;
  const a5 = avg(s.last5);
  const seasonTxt = isFinite(s.seasonAvg) ? `averaging ${fmt1(s.seasonAvg)} this season over ${s.seasonN} games` : "no games yet this season";
  const prevTxt = isFinite(p.info.prevAvg) ? ` (${fmt1(p.info.prevAvg)} last season)` : "";
  let trend = "";
  if (isFinite(a5) && isFinite(s.seasonAvg)) {
    if (a5 > s.seasonAvg * 1.12) trend = ", and he's trending up";
    else if (a5 < s.seasonAvg * 0.88) trend = ", and he's trending down";
  }
  out.push(`He's ${seasonTxt}${prevTxt}. His last ${s.last5.length} games: ${s.last5.map(v => Math.round(v)).join(", ")}${trend}.`);
  const role = { confirmed: "Confirmed starter", expected: "Expected to start", bench: "Coming off the bench", unknown: "Starting lineups not out yet" }[p.info.starterSource];
  if (/(^|\s)(Q|GTD|D)(\s|$)/.test(p.status || "")) out.push(`Draftstars lists him as questionable. Check the news before lock, and re-paste if he's ruled out.`);
  const md = p.info.minutesDown;
  if (md) out.push(`<b>Minutes down:</b> ${md.games.map(g => `${g.min} v ${g.opp} (${g.margin >= 0 ? "won" : "lost"} by ${Math.abs(g.margin)})`).join(" and ")}, against his usual ${md.usual}. ` +
    (md.blowout ? "Those were blowouts, which usually explains it, so expect normal minutes in a close game. "
                : "Not explained by a blowout, so check the news: foul trouble, a minor knock or a rotation change. ") +
    `In past seasons, players in this spot have mostly bounced back, so Tip-Off doesn't mark him down. If you know his role has shrunk, tick Leave out and rebuild.`);
  out.push(`${role}. He's been playing about ${Math.round(s.ewmMin)} minutes a night.` +
    (Math.abs(e.parts.role) >= 0.4 ? ` That's a change from his usual role, worth ${signed(e.parts.role)}.` : ""));
  if (p.opp && p.info.oppRank) {
    const r = p.info.oppRank, n = p.info.rankN, pct = Math.round((p.f.oppAllow - 1) * 100);
    const word = POS_WORD[p.info.pos];
    out.push(`${p.opp} give up ${Math.abs(pct)}% ${pct >= 0 ? "more" : "fewer"} fantasy points to ${word} than average ` +
      `(${r === 1 ? "the most" : ordinal(r) + " most"} of ${n} teams). Matchup effect: ${signed(e.parts.matchup)}.`);
  }
  const ha = p.f.home === 1 ? "at home" : p.f.home === 0 ? "on the road" : null;
  if (ha) out.push(`Playing ${ha} (${signed(e.parts.home)}).` + (p.f.b2b ? ` Second night of a back-to-back (${signed(e.parts.rest)}).` : ""));
  const others = p.info.teamOut.filter(o => o.name !== p.name);
  if (others.length) out.push(`${p.team} are without ${others.map(o => o.name).join(", ")}: about ${Math.round(others.reduce((a, o) => a + o.mins, 0))} minutes a night to share out. Effect on him: ${signed(e.parts.injuries)}.`);
  if (p.opp && isFinite(p.f.margin) && Math.abs(p.f.margin) >= 1) {
    const by = Math.round(Math.abs(p.f.margin));
    out.push(`On recent results ${p.team} would be expected to ${p.f.margin > 0 ? "win" : "lose"} by about ${by}` +
      `${Math.abs(p.f.margin) >= 8 ? ", a big enough gap that starters can sit late if it becomes a blowout" : ""}. Team strength effect: ${signed(e.parts.strength ?? 0)}.`);
  }
  if (Math.abs(e.parts.pace) >= 0.3) out.push(`This game projects ${e.parts.pace > 0 ? "faster and higher-scoring" : "slower and lower-scoring"} than usual (${signed(e.parts.pace)}).`);
  if (lineup) {
    const sw = bestSwap(p, lineup, slate, cap);
    if (sw) out.push(`The best swap the remaining cap allows is ${sw.name} (${fmt1(sw.proj)} for ${money(sw.salary)}), which is ${fmt1(proj - sw.proj)} points ${proj >= sw.proj ? "worse" : "better on his own, but the lineup as a whole scores less"}.`);
  }
  return out;
}

function ordinal(n) { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
