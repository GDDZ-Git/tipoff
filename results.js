// Results tracker: lineups you entered, how they scored, what they won. Stored in this browser (export to move devices).
const KEY = "tipoff.results.v1";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (v) => { const a = Math.abs(Math.round(v * 100) / 100);
  return (v < 0 ? "−$" : "$") + a.toLocaleString("en-AU", { minimumFractionDigits: Number.isInteger(a) ? 0 : 2, maximumFractionDigits: 2 }); };
const pct = (v) => (v < 0 ? "−" : "") + Math.abs(Math.round(v * 100)) + "%";
const f1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
export const KIND = { classic: "NBA full night", single: "NBA single game", cricket: "BBL cricket", nbl: "NBL", nblsingle: "NBL single game" };
export const FORMAT = { gpp: "Tournament", double: "Double / Triple Up", small: "6-player", h2h: "1v1" };
// How alike two lineups in the same contest tend to be (shared players move together): single games share the most.
const OVERLAP = { single: 0.55, nblsingle: 0.55, cricket: 0.45, nbl: 0.4, classic: 0.3 };

export function loadResults() { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } }
export function saveResults(list) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage unavailable */ } }

// Chance a lineup beats a cash line. Corrects for lineups projecting a little high on average and for real scores
// spreading a little wider than predicted. NBA values re-measured in Dec 2026 on the 2025-26 season and this season
// (1,423 single games, 181 full nights); cricket keeps a wider margin.
// NBL measured on 2025-26 (178 single games, 58 slates) with a little extra margin for its smaller sample.
const CAL = { nba: { single: { bias: 0, scale: 1.06 }, classic: { bias: 0.022, scale: 1.08 } }, cricket: { bias: 0.03, scale: 1.2 },
              nbl: { nblsingle: { bias: 0.01, scale: 1.08 }, nbl: { bias: 0.015, scale: 1.12 } } };
const Phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
function erf(x) { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; }
export function lineupOutlook(L, sport, type) {
  const c = CAL[sport][type] || CAL[sport].classic || CAL[sport];
  const mean = L.proj * (1 - c.bias);
  const sd = Math.sqrt(L.players.reduce((a, p) => a + (p.sd * (p.slot === "CAPTAIN" ? 1.5 : 1)) ** 2, 0)) * c.scale;
  // 1v1: you vs one opponent whose lineup averages `opp` and swings about as much as yours, partly in step with yours
  const rho = OVERLAP[type] ?? 0.35, sdDiff = sd * Math.sqrt(2 * (1 - rho));
  return { mean, sd, low: mean - 1.2816 * sd, high: mean + 1.2816 * sd,
           chance: (line) => isFinite(line) && line > 0 ? 1 - Phi((line - mean) / sd) : null,
           h2h: (opp) => isFinite(opp) && opp > 0 ? Phi((mean - opp) / sdDiff) : null };
}

// Typical 1v1 opponent score: from the 1v1s you've logged, otherwise estimated from the contest's cash line
// (1v1 regulars tend to be a bit better than the average entrant, so a little below the top-20% cash line).
export function learnedOpponent(list, type) {
  const v = list.filter(r => r.format === "h2h" && r.type === type).map(r => Number(r.cashLine)).filter(x => x > 0).sort((a, b) => a - b);
  return v.length ? { value: v[Math.floor(v.length / 2)], n: v.length } : null;
}

// Typical cash line for this kind of contest, learned from the ones you've recorded
export function learnedCashLine(list, sport, type, contest) {
  const lines = (sel) => list.filter(r => r.format !== "h2h" && sel(r)).map(r => Number(r.cashLine)).filter(v => v > 0);
  const same = lines(r => r.type === type && r.contest === contest);
  const kind = lines(r => r.type === type);
  const pick = same.length >= 2 ? same : kind;
  if (!pick.length) return null;
  const s = [...pick].sort((a, b) => a - b);
  return { value: s[Math.floor(s.length / 2)], n: pick.length, basis: pick === same ? "this contest" : KIND[type] };
}

export function settled(r) { return r.won !== "" && r.won != null && isFinite(Number(r.won)); }
export function profitOf(r) { return Number(r.won) - Number(r.fee) * Number(r.entries); }

export function summarise(list) {
  const s = list.filter(settled);
  const spent = s.reduce((a, r) => a + r.fee * r.entries, 0), won = s.reduce((a, r) => a + Number(r.won), 0);
  const cashed = s.filter(r => Number(r.won) > 0).length;
  const withLine = s.filter(r => Number(r.cashLine) > 0 && isFinite(r.score));
  const margin = withLine.length ? withLine.reduce((a, r) => a + (r.score - r.cashLine), 0) / withLine.length : null;
  const projGap = s.filter(r => isFinite(r.score) && isFinite(r.proj) && r.proj > 0).map(r => r.score - r.proj);
  return { n: s.length, spent, won, profit: won - spent, roi: spent ? (won - spent) / spent : null, cashRate: s.length ? cashed / s.length : null,
           margin, projGap: projGap.length ? projGap.reduce((a, b) => a + b, 0) / projGap.length : null, pending: list.length - s.length };
}

// ---------- export / import (CSV, so it opens in Excel too) ----------
const COLS = ["id", "created", "gameDate", "sport", "type", "format", "contest", "fee", "entries", "proj", "sd", "chanceAtEntry", "cashLineAtEntry",
              "actual", "dsScore", "cashLine", "won", "players"];
export function toCSV(list) {
  const q = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [COLS.join(","), ...list.map(r => COLS.map(c => q(c === "players" ? JSON.stringify(r.players) : r[c])).join(","))].join("\n");
}
export function fromCSV(text) {
  const rows = []; let row = [], cur = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') inQ = false; else cur += ch; }
    else if (ch === '"') inQ = true; else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const head = rows.shift() || [];
  if (head[0] !== "id") throw new Error("That file isn't a Tip-Off results export.");
  return rows.filter(r => r.length > 3).map(r => {
    const o = Object.fromEntries(head.map((h, i) => [h, r[i]]));
    o.players = o.players ? JSON.parse(o.players) : [];
    for (const k of ["created", "fee", "entries", "proj", "sd", "chanceAtEntry", "cashLineAtEntry", "actual"]) o[k] = o[k] === "" ? null : Number(o[k]);
    return o;
  });
}

const ordinal = (n) => { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

// ---------- rendering ----------
function profitChart(list) {
  const s = list.filter(settled).sort((a, b) => (a.gameDate + a.created).localeCompare(b.gameDate + b.created));
  if (s.length < 2) return "";
  let run = 0; const pts = [0, ...s.map(r => (run += profitOf(r)))];
  const W = 640, H = 160, pad = 8, lo = Math.min(0, ...pts), hi = Math.max(0, ...pts), span = hi - lo || 1;
  const X = (i) => pad + i / (pts.length - 1) * (W - 2 * pad), Y = (v) => pad + (hi - v) / span * (H - 2 * pad);
  const d = pts.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(" ");
  const up = run >= 0;
  return `<figure class="chart"><figcaption>Profit over your last ${s.length} entries</figcaption>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Running profit, now ${money(run)}">
      <line x1="${pad}" x2="${W - pad}" y1="${Y(0)}" y2="${Y(0)}" class="zero"/>
      <path d="${d}" class="${up ? "up" : "down"}"/>
      <circle cx="${X(pts.length - 1)}" cy="${Y(run)}" r="4" class="${up ? "up" : "down"}"/>
    </svg></figure>`;
}

function breakdown(list) {
  const groups = new Map();
  for (const r of list.filter(settled)) { const k = r.type + "|" + (r.format || "gpp"); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  if (!groups.size) return "";
  const lines = list.some(r => settled(r) && Number(r.cashLine) > 0);   // the Draftstars export has no cash lines; show these once you add some
  const sorted = [...groups].sort((a, b) => b[1].length - a[1].length);
  return `<h2 class="sec">By contest type</h2><div class="tablewrap"><table class="res">
    <thead><tr><th>Contest type</th><th class="n">Entries</th><th class="n">Cashed / won</th><th class="n">Spent</th><th class="n">Profit</th><th class="n">Return</th>
      ${lines ? `<th class="n">Typical line to beat</th><th class="n">Your score vs line</th>` : ""}</tr></thead>
    <tbody>${sorted.map(([k, rs]) => { const [type, fmt] = k.split("|"); const s = summarise(rs);
      const cl = fmt === "h2h" ? learnedOpponent(rs, type) : learnedCashLine(rs, null, type, null);
      return `<tr><td>${esc(KIND[type] || type)} <small>${esc(FORMAT[fmt] || "")}</small></td><td class="n">${s.n}</td><td class="n">${Math.round(s.cashRate * 100)}%</td>
        <td class="n">${money(s.spent)}</td><td class="n ${s.profit >= 0 ? "pos" : "neg"}">${money(s.profit)}</td><td class="n">${s.roi == null ? "" : pct(s.roi)}</td>
        ${lines ? `<td class="n">${cl ? f1(cl.value) + (fmt === "h2h" ? " (opponent)" : "") : ""}</td><td class="n">${s.margin == null ? "" : (s.margin >= 0 ? "+" : "−") + f1(Math.abs(s.margin))}</td>` : ""}</tr>`; }).join("")}
    </tbody></table></div>`;
}

export function renderResults(list, filter, scoreOf) {
  const sel = list.filter(r => filter === "all" || r.sport === filter);
  sel.forEach(r => { const a = scoreOf(r); r.score = isFinite(Number(r.dsScore)) && r.dsScore !== "" && r.dsScore != null ? Number(r.dsScore) : a; r.autoScore = a; });
  const s = summarise(sel);
  const open = sel.filter(r => !settled(r)).sort((a, b) => b.created - a.created);
  const done = sel.filter(settled).sort((a, b) => (b.gameDate + b.created).localeCompare(a.gameDate + a.created));
  const tile = (v, label, cls = "") => `<div class="tile ${cls}"><b>${v}</b>${label}</div>`;
  const chip = (k, label) => `<button class="fchip" data-act="rfilter" data-f="${k}" aria-pressed="${filter === k}">${label}</button>`;
  return `
  <div class="chead"><div><span class="kicker plain">Your results</span><h1>How the lineups are doing</h1>
    <p>Mark a lineup as entered from its card. Scores fill in once the stats are in; add what you won and the cash line.</p></div>
    <div class="tools">${chip("all", "All")}${chip("nba", "NBA")}${chip("nbl", "NBL")}${chip("cricket", "Cricket")}</div></div>
  <div class="tiles">
    ${tile(s.n ? Math.round(s.cashRate * 100) + "%" : "–", `cashed or won (${s.n} settled)`, "lead")}
    ${tile(s.n ? money(s.profit) : "–", "profit", s.profit > 0 ? "pos" : s.profit < 0 ? "neg" : "")}
    ${tile(s.roi == null ? "–" : pct(s.roi), "return on entry fees")}
    ${s.margin == null ? tile(s.n ? money(s.spent) : "–", "spent on entries") : tile((s.margin >= 0 ? "+" : "−") + f1(Math.abs(s.margin)), "average score vs line to beat")}
  </div>
  ${s.n >= 1 && s.n < 30 ? `<p class="hint">Results from fewer than about 30 entries mostly reflect luck. Keep logging before drawing conclusions.</p>` : ""}
  ${profitChart(sel)}
  ${open.length ? `<h2 class="sec">To settle (${open.length})</h2><div class="settle">${open.map(r => settleCard(r)).join("")}</div>` : ""}
  ${breakdown(sel)}
  ${done.length ? `<h2 class="sec">History</h2><div class="tablewrap"><table class="res">
    <thead><tr><th>Date</th><th>Contest</th><th class="n">Entries</th><th class="n">Projected</th><th class="n">Scored</th><th class="n">Line to beat</th><th class="n">Finished</th><th class="n">Won</th><th class="n">Profit</th><th></th></tr></thead>
    <tbody>${done.map(r => { const p = profitOf(r); return `<tr>
      <td>${esc(r.gameDate)}</td><td>${esc(r.contest)}<small> ${esc(KIND[r.type] || "")}, ${esc(FORMAT[r.format || "gpp"])}</small></td><td class="n">${r.entries} × ${money(r.fee)}</td>
      <td class="n">${isFinite(r.proj) && r.proj > 0 ? f1(r.proj) : ""}</td><td class="n">${isFinite(r.score) ? f1(r.score) : ""}</td><td class="n">${Number(r.cashLine) > 0 ? f1(Number(r.cashLine)) : r.opponent ? `<small>v ${esc(r.opponent)}</small>` : ""}</td>
      <td class="n">${r.position ? ordinal(r.position) : ""}</td>
      <td class="n">${money(Number(r.won))}</td><td class="n ${p >= 0 ? "pos" : "neg"}">${money(p)}</td>
      <td><button class="btn quiet sm" data-act="reopen" data-rid="${r.id}">Edit</button></td></tr>`; }).join("")}</tbody></table></div>` : ""}
  ${!list.length ? `<div class="empty small"><p>No entries yet. Upload your Draftstars history below, or press <b>I entered this</b> on lineups you play.</p></div>` : ""}
  <div class="io">
    <button class="btn" data-act="export">Export results (CSV)</button>
    <label class="btn primary">Import Draftstars history<input type="file" id="import" accept=".csv,text/csv" hidden></label>
    <span class="hint">On Draftstars: Account, then History, then export to CSV, and upload it here (re-uploading only adds new entries). The same button also takes a Tip-Off export. Results are saved in this browser.</span>
  </div>`;
}

function settleCard(r) {
  const auto = r.autoScore;
  return `<article class="scard" data-rid="${r.id}">
    <div class="shead"><div><b>${esc(r.contest)}</b><span>${esc(r.gameDate)}, ${esc(KIND[r.type] || "")}, ${esc(FORMAT[r.format || "gpp"])}, ${r.entries} × ${money(r.fee)}</span></div>
      <div class="sproj">Projected <b>${f1(r.proj)}</b>${r.chanceAtEntry != null ? `<span>${Math.round(r.chanceAtEntry * 100)}% chance to ${r.format === "h2h" ? "win" : "cash"}</span>` : ""}</div></div>
    <p class="splayers">${r.players.map(p => `${p.slot === "CAPTAIN" ? "CAP" : p.slot} ${esc(p.name)}`).join(", ")}</p>
    <div class="sfields">
      <label>Score<input type="number" step="0.01" inputmode="decimal" data-field="dsScore" value="${r.dsScore ?? ""}" placeholder="${auto != null ? f1(auto) : "waiting for stats"}"></label>
      <label>${r.format === "h2h" ? "Opponent's score" : "Cash line"}<input type="number" step="0.01" inputmode="decimal" data-field="cashLine" value="${r.cashLine ?? ""}" placeholder="${r.format === "h2h" ? "their final score" : "lowest paid score"}"></label>
      <label>Won ($)<input type="number" step="0.01" inputmode="decimal" data-field="won" value="${r.won ?? ""}" placeholder="0 if no cash"></label>
      <button class="btn primary" data-act="settle" data-rid="${r.id}">Save</button>
      <button class="btn quiet" data-act="delentry" data-rid="${r.id}">Delete</button>
    </div>
    <p class="hint">${auto != null ? `Tip-Off worked out a score of ${f1(auto)} from the stats. Leave Score blank to use it, or type Draftstars' figure.` : "The score fills in automatically once the game's stats are in (usually the next morning; cricket can take a day or two)."}</p>
  </article>`;
}

// ---------- Draftstars "history" export (Account > History > Export) ----------
export const isDraftstarsHistory = (text) => /^\uFEFF?Sport,Date,Contest Name,Entry Fee,Points/i.test(text.trim());
function splitCsv(text) {
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
export function fromDraftstarsHistory(text) {
  const rows = splitCsv(text.replace(/^\uFEFF/, ""));
  const head = rows.shift().map(h => h.trim().toLowerCase());
  const col = (name) => head.indexOf(name);
  const C = { sport: col("sport"), date: col("date"), name: col("contest name"), fee: col("entry fee"), pts: col("points"), pos: col("position"),
              cash: col("winnings non ticket"), ticket: col("winnings ticket"), type: col("game type"), sub: col("game sub type"),
              opp: col("h2h opponent"), entry: col("entry id"), contest: col("contest id") };
  const out = [], skipped = { rapid: 0, free: 0, other: 0 };
  for (const r of rows) {
    const g = (k) => (C[k] >= 0 ? (r[C[k]] || "").trim() : "");
    if (!g("sport") && !g("contest name") && !g("name")) continue;
    const sportRaw = g("sport").toUpperCase(), name = g("name").replace(/\s+/g, " "), fee = Number(g("fee")) || 0;
    const won = (Number(g("cash")) || 0) + (Number(g("ticket")) || 0);
    if (/rapid/i.test(g("type"))) { skipped.rapid++; continue; }
    if (fee === 0 && won === 0) { skipped.free++; continue; }
    const sport = sportRaw === "NBA" ? "nba" : sportRaw === "NBL" ? "nbl" : /CRICKET|BBL|T20/.test(sportRaw) ? "cricket" : null;
    if (!sport) { skipped.other++; continue; }
    const m = g("date").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/);    // d/m/yyyy h:mm, Sydney time
    const iso = m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : "";
    const created = m ? Date.parse(`${iso}T${m[4].padStart(2, "0")}:${m[5]}:00+11:00`) : Date.now();
    const sub = g("sub"), lname = name.toLowerCase();
    const format = /h2h/i.test(sub) || /\bh2h\b/.test(lname) ? "h2h" : /double up|triple up|50.?50/.test(lname) ? "double"
      : /\b6-(player|man)\b/.test(lname) ? "small" : "gpp";
    const one = /\s(v|vs)\s/i.test(name);
    const type = sport === "cricket" ? "cricket" : sport === "nbl" ? (one ? "nblsingle" : "nbl") : one ? "single" : "classic";
    out.push({ id: "ds-" + g("entry"), source: "draftstars", created, gameDate: iso, sport, type, format, contest: name,
      fee, entries: 1, proj: null, sd: null, chanceAtEntry: null, cashLineAtEntry: null, actual: null,
      dsScore: g("pts") === "" ? null : Number(g("pts")), cashLine: null, won, position: g("pos") ? Number(g("pos")) : null,
      opponent: g("opp") || null, contestCode: g("contest") || null, players: [] });
  }
  return { records: out, skipped };
}

// Add Draftstars rows: skip ones already imported, and fill in matching "I entered this" entries instead of duplicating them
const normName = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9$]+/g, " ").trim();
export function mergeDraftstars(list, records) {
  const have = new Set(list.map(r => r.id).concat(list.flatMap(r => r.dsEntryIds || [])));
  let added = 0, linked = 0, dupes = 0;
  for (const d of records) {
    if (have.has(d.id)) { dupes++; continue; }
    const day = Date.parse(d.gameDate + "T00:00:00Z");
    const mine = list.find(r => r.source !== "draftstars" && r.players?.length && normName(r.contest) === normName(d.contest) &&
      Math.abs(Date.parse(r.gameDate + "T00:00:00Z") - day) <= 86400000 && (r.dsEntryIds || []).length < (r.entries || 1));
    if (mine) {
      mine.dsEntryIds = [...(mine.dsEntryIds || []), d.id];
      const n = mine.dsEntryIds.length;
      mine.won = (n === 1 ? 0 : Number(mine.won) || 0) + d.won;
      mine.dsScore = d.dsScore; mine.position = d.position; mine.opponent = d.opponent || mine.opponent;
      if (n === 1) mine.format = mine.format || d.format;
      linked++;
    } else { list.push(d); added++; }
    have.add(d.id);
  }
  return { added, linked, dupes };
}
