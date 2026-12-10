// Plain-English reasons for cricket picks.
import { BBL_TEAMS } from "./cricket.js";

const f1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
const signed = (v) => (v >= 0 ? "+" : "−") + f1(Math.abs(v));
const money = (v) => "$" + Math.round(v).toLocaleString("en-AU");
const pct = (v) => Math.round(v * 100) + "%";
const teamName = (c) => BBL_TEAMS[c]?.[0] || c;
const groundName = { "adelaide oval": "Adelaide Oval", "brisbane cricket ground": "the Gabba", "bellerive oval": "Bellerive Oval",
  "marvel stadium": "Marvel Stadium", "melbourne cricket ground": "the MCG", "perth stadium": "Perth Stadium",
  "sydney cricket ground": "the SCG", "sydney showground stadium": "Sydney Showground" };

export function role(p) {
  const s = p.snap;
  if (!s || s.n < 3) return "";
  const bats = isFinite(s.pos) && s.batted > 0.5, bowls = isFinite(s.balls) && s.balls >= 9;
  const where = !bats ? "" : s.pos <= 2.6 ? "opens the batting" : s.pos <= 4.6 ? "bats in the top order" : s.pos <= 6.6 ? "bats in the middle order" : "bats down the order";
  const overs = bowls ? `bowls about ${f1(s.balls / 6)} overs` : "";
  return [where, overs].filter(Boolean).join(" and ");
}

export function cricketFactors(p) {
  if (!p.explain) return [];
  return [{ key: "base", label: "Form and role", value: p.explain.base, base: true },
    ...[["matchup", "Opposition"], ["ground", "Ground"], ["home", "Home / away"]]
      .map(([k, label]) => ({ key: k, label, value: p.explain.parts[k] })).filter(f => Math.abs(f.value) >= 0.05)];
}

export function cricketShort(p, ranks) {
  const bits = [];
  const vr = ranks.rank.get(p.name);
  if (vr && vr <= 4) bits.push(`#${vr} value in the match`);
  const r = role(p); if (r) bits.push(r);
  if (p.pPlay < 0.75 && p.pPlay > 0) bits.push(`${pct(p.pPlay)} chance to play`);
  const e = p.explain?.parts || {};
  if (e.matchup >= 0.8) bits.push(`good matchup ${signed(e.matchup)}`);
  if (e.ground >= 0.8) bits.push(`high-scoring ground ${signed(e.ground)}`);
  if (p.note && bits.length < 3) bits.push(p.note);
  const t = bits.slice(0, 3).join(", ") || `${f1(p.proj / p.salary * 1000)} pts per $1k`;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function cricketRundown(p, slate, ranks, lineup, cap) {
  const out = [];
  const vr = ranks.rank.get(p.name);
  out.push(`Projected <b>${f1(p.proj)}</b> points for <b>${money(p.salary)}</b>, which is ${f1(p.proj / p.salary * 1000)} points per $1,000` +
    (vr ? `, the <b>#${vr}</b> value of ${ranks.n} players in this match.` : "."));
  const s = p.snap;
  if (p.teamGuess) out.push(`The pasted list didn't say which side he's on, so I've assumed ${teamName(p.team)}. To fix it, paste the Draftstars page normally (Ctrl+V) so Tip-Off can read the team Draftstars shows in bold.`);
  if (p.pPlay >= 1) out.push(`Named in the XI.`);
  else if (p.pPlay === 0) out.push(`Not in the XI.`);
  else out.push(`Teams aren't announced yet. I estimate a ${pct(p.pPlay)} chance he plays, based on where his price sits in the ${teamName(p.team)} squad` +
    (p.subName ? `. If he's left out, Draftstars' Sub swaps in ${p.subName}, and that's included in the projection.` : "."));
  if (p.pPlay > 0 && p.pPlay < 1) out.push(`If he plays, he projects ${f1(p.ifPlays)}.`);
  const r = role(p);
  if (r) out.push(`He ${r}${p.positions.length > 1 ? ", and Draftstars lets you pick him as a batter or a bowler" : ""}.`);
  if (s && s.n >= 1) {
    const avgTxt = isFinite(s.fL) ? `He averages ${f1(s.fL)} Draftstars points across his recent T20s` : "";
    const bblTxt = s.nBbl >= 3 && isFinite(s.bbl) ? ` (${f1(s.bbl)} in the BBL)` : "";
    out.push(`${avgTxt}${bblTxt}. His last ${s.recent.length}: ${s.recent.map(g => `${Math.round(g.f)} (${g.e} v ${g.vs})`).join(", ")}.`);
  } else if (p.note) out.push(p.note + ".");
  const e = p.explain?.parts;
  if (e) {
    const opp = teamName(p.opp);
    if (Math.abs(e.matchup) >= 0.3) out.push(`${opp} have a ${e.matchup > 0 ? "weaker" : "stronger"} ${p.snap?.balls >= 9 && !(p.snap?.pos <= 6) ? "batting line-up" : "bowling attack"} than average, going by their likely XI (${signed(e.matchup)}).`);
    if (Math.abs(e.ground) >= 0.3 && p.venue) out.push(`${groundName[p.venue] || p.venue} has been a ${e.ground > 0 ? "high" : "low"}-scoring BBL ground (${signed(e.ground)}).`);
    if (Math.abs(e.home) >= 0.2) out.push(`${e.home > 0 ? "Playing at home" : "Playing away"} (${signed(e.home)}).`);
  }
  if (lineup) {
    const inL = new Set(lineup.names), room = cap - lineup.salary;
    const alt = slate.proj.filter(q => !inL.has(q.name) && q.proj > 0 && !slate.excluded.includes(q.name) &&
      q.positions.includes(p.slot) && q.salary <= p.salary + room).sort((a, b) => b.proj - a.proj)[0];
    if (alt) out.push(`The best swap the remaining cap allows is ${alt.name} (${f1(alt.proj)} for ${money(alt.salary)}), ${f1(Math.abs(p.proj - alt.proj))} points ${p.proj >= alt.proj ? "worse" : "better on his own, but the lineup as a whole scores less"}.`);
  }
  return out;
}
