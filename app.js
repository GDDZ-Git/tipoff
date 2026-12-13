import { parquetReadObjects } from "./index.js";
import { decompress as zstd } from "./fzstd.mjs";
import highsLoader from "./highs.mjs";
import { COLUMNS, DATA_URL, cleanRows, buildHistory, trainModel, projectSlate, expectedMargin } from "./core.js";
import { parsePastedText, parseCSV, prepareSlate, textFromClipboardHtml } from "./parse.js";
import { bestLineups, RULES, isSingle } from "./optimize.js";
import { NBL_DATA_URL, buildNbl } from "./nbl.js";
import { valueRanks, shortReason, rundown, factors } from "./explain.js";
import { CRICKET_DATA_URL, buildCricketHistory, trainCricket, projectCricket, normCricTeam } from "./cricket.js";
import { cricketShort, cricketRundown, cricketFactors } from "./cricket-explain.js";
import { actualNba } from "./core.js";
import { actualCricket } from "./cricket.js";
import { loadResults, saveResults, lineupOutlook, learnedCashLine, learnedOpponent, renderResults, settled, toCSV, fromCSV,
         isDraftstarsHistory, fromDraftstarsHistory, mergeDraftstars } from "./results.js";

const $ = (s) => document.querySelector(s);
const STORE = "tipoff.contests.v1";
const S = { view: "contest", results: loadResults(), rfilter: "all", hist: null, model: null, highs: null, latest: null, contests: [], current: null, cric: null, cricModel: null, cricP: null, nbl: null, nblP: null };
const sydDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date());

// Cricket stats load only when the first cricket contest is added
function ensureCricket() {
  if (!S.cricP) S.cricP = (async () => {
    const res = await fetch(CRICKET_DATA_URL, { cache: "no-cache" });
    if (!res.ok) throw new Error("couldn't load the cricket stats (data/cricket.json)");
    const data = await res.json();
    S.cric = buildCricketHistory(data);
    S.cricModel = trainCricket(S.cric.feats);
    showStatus();
  })();
  return S.cricP;
}
function showStatus() {
  const age = S.latest ? (Date.parse(nyDate()) - Date.parse(S.latest)) / 86400000 : 0;
  let t = `NBA stats to ${S.latest}`;
  if (S.cric) t += `, cricket to ${S.cric.latest}`;
  if (S.nbl) t += `, NBL to ${S.nbl.latest}`;
  const nblGap = S.nbl?.missing?.length ? `. NBL stats don't have ${S.nbl.missing.map(([, h, a]) => `${h} v ${a}`).join(", ")} yet, so minutes and DNPs from ${S.nbl.missing.length > 1 ? "those games" : "that game"} aren't picked up` : "";
  // Tonight's slate (US date) should have last night's games in the stats. If not, players just back from injury,
  // minutes drops and DNPs from last night are invisible, so Safe picks can't catch them.
  const warn = age >= 2 ? `. Last night's NBA games aren't in the stats yet, so last-night injury returns and minutes changes won't be picked up. Check again in a few hours.` : "";
  setStatus(t + warn + nblGap, age >= 2 || nblGap ? "warn" : "ok");
}
// NBL stats load only when the first NBL contest is added (built daily by .github/workflows/nbl-data.yml)
function ensureNbl() {
  if (!S.nblP) S.nblP = (async () => {
    const res = await fetch(NBL_DATA_URL, { cache: "no-cache" });
    if (!res.ok) throw new Error("couldn't load the NBL stats (data/nbl.json)");
    S.nbl = buildNbl(await res.json());
    showStatus();
  })();
  return S.nblP;
}
const money = (v) => "$" + Math.round(v).toLocaleString("en-AU");
const f1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nyDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

const sportOf = (c) => c.type === "cricket" ? "cricket" : c.type === "nbl" || c.type === "nblsingle" ? "nbl" : "nba";
const KIND = { classic: "NBA full night", single: "NBA single game", cricket: "BBL cricket", nbl: "NBL", nblsingle: "NBL single game" };
// Basketball stats and today's date for a contest: NBA games are dated in New York, NBL games in Australia
const ball = (c) => sportOf(c) === "nbl" ? { hist: S.nbl?.hist, model: S.nbl?.model, date: sydDate() } : { hist: S.hist, model: S.model, date: nyDate() };
// Salary above which a player counts as a core pick: the average salary per lineup slot
const coreThreshold = (c) => { const R = RULES[c.type]; const n = R.captainMult ? R.flex + R.captainMult : Object.values(R.slots).reduce((a, b) => a + b, 0); return capOf(c) / n; };
const capOf = (c) => (c.cap >= 30000 && c.cap <= 200000 ? c.cap : null) || RULES[c.type].cap;
const LONG_TEAM = { MLR: "Melbourne Renegades", MLS: "Melbourne Stars", PER: "Perth Scorchers", SYS: "Sydney Sixers", SYT: "Sydney Thunder",
  ADS: "Adelaide Strikers", BRH: "Brisbane Heat", HBH: "Hobart Hurricanes" };

function setStatus(text, kind = "busy") { const el = $("#status"); el.textContent = text; el.dataset.kind = kind; }

// ---------- saving contests between visits (this browser only) ----------
function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify(S.contests.map(c => ({
      id: c.id, label: c.label, customLabel: c.customLabel, input: c.input, typeChoice: c.typeChoice, minDiff: c.minDiff, safeOnly: c.safeOnly, coreRule: c.coreRule, allowed: c.allowed, cashLine: c.cashLine, oppScore: c.oppScore, h2hCount: c.h2hCount, h2hStake: c.h2hStake,
      locked: c.locked, excluded: c.excluded, count: c.count, created: c.created }))));
  } catch { /* storage unavailable: the dashboard still works for this visit */ }
}
async function restore() {
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(STORE) || "[]"); } catch { /* ignore */ }
  const fresh = saved.filter(c => Date.now() - c.created < 36 * 3600 * 1000);   // contests expire after a day and a half
  for (const c of fresh) { try { S.contests.push(await makeContest(c)); } catch (e) { console.warn("Couldn't restore", c.label, e); } }
}

// ---------- loading ----------
async function loadSeason(season) {
  const res = await fetch(DATA_URL(season), { cache: "no-cache" });
  if (!res.ok) return [];
  return parquetReadObjects({ file: await res.arrayBuffer(), columns: COLUMNS, compressors: { ZSTD: (b) => zstd(b) } });
}

async function init() {
  render();
  try {
    setStatus("Loading NBA stats…");
    const now = new Date(), y = now.getUTCFullYear(), cur = now.getUTCMonth() >= 8 ? y + 1 : y;
    const highsP = highsLoader({ locateFile: (f) => new URL("./" + f, import.meta.url).href });
    const parts = await Promise.all([cur - 2, cur - 1, cur].map(loadSeason));
    setStatus("Training the model…");
    await new Promise(r => setTimeout(r, 20));
    const rows = cleanRows(parts.flat());
    if (!rows.length) throw new Error("no stats downloaded");
    S.hist = buildHistory(rows);
    S.model = trainModel(S.hist.feats);
    S.latest = rows[rows.length - 1].date;
    S.highs = await highsP;
    showStatus();
    $("#open-add").disabled = false;
    await restore();
    S.current = S.contests[0]?.id ?? null;
    render();
  } catch (e) {
    console.error(e);
    setStatus("Couldn't load the NBA stats. Check your connection and reload. (" + e.message + ")", "error");
  }
}

// ---------- contests ----------
function parseInput(input) {
  if (input.mode === "csv") return parseCSV(input.text);
  const parsed = parsePastedText(input.text);
  if (!parsed.players.length) throw new Error("Couldn't find any players. Copy the whole Draftstars lineup page (Ctrl+A, Ctrl+C) and paste again.");
  return parsed;
}

async function makeContest(cfg) {
  const slate = prepareSlate(parseInput(cfg.input), cfg.typeChoice);
  if (slate.type === "cricket") {
    slate.players.forEach(p => { p.game = { home: normCricTeam(p.game.home), away: normCricTeam(p.game.away) }; if (p.team) p.team = normCricTeam(p.team); });
    if (!S.cric) { setStatus("Loading cricket stats…"); await ensureCricket(); }
  }
  if ((slate.type === "nbl" || slate.type === "nblsingle") && !S.nbl) { setStatus("Loading NBL stats…"); await ensureNbl(); }
  const c = { id: cfg.id || String(Date.now()), created: cfg.created || Date.now(), input: cfg.input, typeChoice: cfg.typeChoice,
              minDiff: cfg.minDiff, locked: cfg.locked || [], excluded: cfg.excluded || [], count: cfg.count || 3,
              safeOnly: cfg.safeOnly !== false, coreRule: cfg.coreRule, allowed: cfg.allowed || [], cashLine: cfg.cashLine ?? null, oppScore: cfg.oppScore ?? null, h2hCount: cfg.h2hCount ?? 4, h2hStake: cfg.h2hStake ?? 2,
              ...slate };
  c.customLabel = cfg.customLabel === true ||
    (cfg.customLabel === undefined && !!cfg.label && !isAutoLabel(cfg.label) && !slate.title && cfg.label !== prettyTitle(slate));  // older saves had no flag
  c.label = c.customLabel ? cfg.label : prettyTitle(slate);
  solve(c);
  return c;
}

function prettyTitle(slate) {
  if (slate.title) return slate.title.replace(/\b\w+/g, w => w[0] + w.slice(1).toLowerCase())
    .replace(/^Nba/, "NBA").replace(/^Nbl/, "NBL").replace(/^Bbl/, "BBL").replace(/^Wbbl/, "WBBL").replace(/ V /g, " v ").replace(/(\d)-Man\b/g, "$1-Man");
  const g = slate.players[0]?.game;
  const nbl = slate.type === "nbl" || slate.type === "nblsingle";
  const pair = g ? (g.homeUnknown ? `${g.away} v ${g.home}` : slate.type === "cricket" || nbl ? `${g.home} v ${g.away}` : `${g.away} @ ${g.home}`) : "";
  if (slate.type === "cricket") return `BBL: ${pair}`;
  if (slate.type === "single") return `NBA: ${pair}`;
  if (slate.type === "nblsingle") return `NBL: ${pair}`;
  if (nbl) return slate.games.length === 1 ? `NBL: ${pair}` : `NBL: ${slate.games.length} games`;
  return `NBA full night: ${slate.games.length} games`;
}
// Old automatic names ("Full night: DENVER NUGGETS @ ...") are rebuilt; names you typed are kept
const isAutoLabel = (l) => !l || /^(Full night|Single game|Cricket): /.test(l);

function solve(c) {
  if (c.type === "cricket") { const r = projectCricket(c.players, S.cric, S.cricModel, sydDate()); c.proj = r.players; c.cricMeta = r; }
  else { const b = ball(c); c.proj = projectSlate(c.players, b.hist, b.model, b.date); }
  // Safe picks only: leave out risky players unless you've allowed or locked them
  // Core players (priced above the average slot) must be locked into 25+ minutes. On by default for full-night
  // and NBL 7-player contests; in single games it's a warning, because there it left out too many stars (see README).
  if (c.coreRule == null) c.coreRule = !isSingle(c.type) && c.type !== "cricket";
  const coreLine = coreThreshold(c);
  for (const p of c.proj) {
    p.coreWarn = null;
    if (!p.core || p.core.ok || p.out || !(p.salary >= coreLine) || (p.safety && !p.safety.safe)) continue;
    if (c.coreRule) p.safety = { safe: false, reason: `priced as a core player, but ${p.core.reason}`, core: true };
    else p.coreWarn = p.core.reason;
  }
  c.risky = c.proj.filter(p => p.safety && !p.safety.safe && !p.out && !c.allowed.includes(p.name) && !c.locked.includes(p.name)).map(p => p.name);
  // Single games: never captain a player averaging under 20 minutes (16-17 in the NBL). On past games this never
  // changed a lineup when the salary cap was right; it's a guard against a wrong cap or an odd price list.
  if (isSingle(c.type)) { const minCap = 20 * (sportOf(c) === "nbl" ? 40 / 48 : 1); for (const p of c.proj) p.noCaptain = !(p.info?.snap?.ewmMin >= minCap); }
  const excluded = c.safeOnly ? [...new Set([...c.excluded, ...c.risky])] : c.excluded;
  c.lineups = bestLineups(S.highs, c.proj, c.type, { n: c.count, minDiff: c.minDiff, locked: c.locked, excluded, cap: capOf(c) });
  c.captainGuardOff = false;
  if (!c.lineups.length && isSingle(c.type)) {        // nothing fits with the captain guard: build without it, and say so
    c.proj.forEach(p => { p.noCaptain = false; });
    c.lineups = bestLineups(S.highs, c.proj, c.type, { n: c.count, minDiff: c.minDiff, locked: c.locked, excluded, cap: capOf(c) });
    c.captainGuardOff = c.lineups.length > 0;
  }
  c.ranks = valueRanks(c);
}

async function build() {
  $("#error").textContent = "";
  try {
    const mode = document.querySelector("input[name=mode]:checked").value;
    let text;
    if (mode === "paste") { text = $("#paste").value; if (!text.trim()) throw new Error("Paste the player list first."); }
    else { const file = $("#csv").files[0]; if (!file) throw new Error("Choose the Player CSV first."); text = await file.text(); }
    const cfg = { input: { mode, text }, typeChoice: $("#ctype").value, minDiff: Number($("#mindiff").value), label: $("#cname").value.trim(), customLabel: !!$("#cname").value.trim(),
                  safeOnly: $("#safeonly").checked };
    const probe = prepareSlate(parseInput(cfg.input), cfg.typeChoice);
    const existing = S.contests.find(c => c.key === probe.key);      // same games + contest type: update it instead of duplicating
    if (existing) Object.assign(cfg, { id: existing.id, locked: existing.locked, excluded: existing.excluded, allowed: existing.allowed, count: existing.count, cashLine: existing.cashLine, oppScore: existing.oppScore, h2hCount: existing.h2hCount, h2hStake: existing.h2hStake, label: cfg.label || existing.label, customLabel: cfg.customLabel || existing.customLabel });
    const c = await makeContest(cfg);
    S.contests = existing ? S.contests.map(x => x.id === c.id ? c : x) : [c, ...S.contests];
    S.current = c.id; S.view = "contest";
    save(); render();
    if (probe.corrected) alertBox(`This contest has ${probe.slots || ""} slots, so I built ${RULES[probe.type].label} lineups instead of ${RULES[probe.corrected.from].label}.`);
    $("#add").close();
    $("#paste").value = ""; $("#cname").value = ""; $("#csv").value = "";
  } catch (e) { console.error(e); $("#error").textContent = e.message; }
}

// ---------- rendering ----------
function render() { renderSidebar(); renderMain(); }

function renderSidebar() {
  const open = S.results.filter(r => !settled(r)).length;
  $("#nav-results").setAttribute("aria-current", S.view === "results");
  $("#nav-results").querySelector("span").textContent = S.results.length ? `${S.results.length} entr${S.results.length === 1 ? "y" : "ies"}${open ? `, ${open} to settle` : ""}` : "Track what you enter";
  $("#contests").innerHTML = S.contests.length ? S.contests.map(c => `
    <button class="ctab" data-act="select" data-id="${c.id}" data-sport="${sportOf(c)}" aria-current="${S.view === "contest" && c.id === S.current}">
      <b>${esc(c.label)}</b>
      <span>${{ classic: "Full night", single: "Single game", cricket: "Cricket", nbl: "NBL", nblsingle: "NBL single game" }[c.type]}${c.lineups[0] ? `, best ${f1(c.lineups[0].proj)}` : ""}</span>
    </button>`).join("") : `<p class="empty-list">Contests you add show up here.</p>`;
}

function scoreOf(r) {
  const vals = r.players.map(p => {
    const v = r.sport === "cricket" ? (S.cric ? actualCricket(S.cric, p.id, r.gameDate) : null)
      : r.sport === "nbl" ? (S.nbl ? actualNba(S.nbl.hist, p.pid, r.gameDate) : null) : (S.hist ? actualNba(S.hist, p.pid, r.gameDate) : null);
    return v == null ? null : v * (p.slot === "CAPTAIN" ? 1.5 : 1);
  });
  const known = vals.filter(v => v != null).length;
  if (known < Math.ceil(vals.length / 2)) return null;           // stats for this game aren't in yet
  return vals.reduce((a, v) => a + (v ?? 0), 0);                    // a player with no line didn't play: 0
}

function renderMain() {
  const m = $("#main");
  if (S.view === "results") {
    if (S.results.some(r => r.sport === "cricket") && !S.cric) ensureCricket().then(renderMain).catch(() => {});
    if (S.results.some(r => r.sport === "nbl") && !S.nbl) ensureNbl().then(renderMain).catch(() => {});
    delete m.dataset.sport;
    m.innerHTML = renderResults(S.results, S.rfilter, scoreOf);
    return;
  }
  const c = S.contests.find(x => x.id === S.current);
  if (!c) {
    delete m.dataset.sport;
    m.innerHTML = `<div class="empty"><h1>Paste a contest, get three lineups.</h1>
      <div class="chips"><span class="chip nba">NBA</span><span class="chip nbl">NBL</span><span class="chip cricket">BBL cricket</span></div>
      <p>Copy any contest's lineup page from Draftstars and paste it in. Tip-Off projects every player and picks the 3 best lineups under the cap.
         Click any player to see why he's in.</p>
      <button class="btn primary" data-act="add" ${S.highs ? "" : "disabled"}>+ Add a contest</button></div>`;
    return;
  }
  const rules = RULES[c.type];
  const plan = h2hPlan(c);
  const inCount = new Map();
  c.lineups.forEach(L => L.names.forEach(n => inCount.set(n, (inCount.get(n) || 0) + 1)));
  m.dataset.sport = sportOf(c);
  const matchTxt = c.type === "cricket"
    ? `${LONG_TEAM[c.players[0].game.home] || c.players[0].game.home} v ${LONG_TEAM[c.players[0].game.away] || c.players[0].game.away}`
    : c.games.length === 1 ? (sportOf(c) === "nbl" ? c.games[0].split("@").reverse().join(" v ") : c.games[0].replace("@", " @ ")) : `${c.games.length} games`;
  m.innerHTML = `
    <div class="chead">
      <div><span class="kicker">${esc(capOf(c) !== rules.cap ? rules.label.replace(/\$\d+k/, "$" + Math.round(capOf(c) / 1000) + "k") : rules.label)}</span><h1>${esc(c.label)}</h1>
        <p>${esc(matchTxt)}, ${c.players.length} players.${esc(favouriteTxt(c))}${c.captainTab ? " Captain prices were converted to base prices." : ""}${c.captainGuardOff ? " No lineup fits under the cap with a 20-minute captain, so the captain may be a low-minutes player: check the salary cap." : ""}${c.cap ? "" : ` The salary cap wasn't on what you pasted, so this assumes ${money(capOf(c))}: if Draftstars shows a different cap, paste the whole lineup page (Ctrl+A) to pick it up.`}</p>
        ${cashLineField(c)}</div>
      <div class="tools">
        <button class="btn safe-toggle" data-act="safe" aria-pressed="${c.safeOnly}">${c.safeOnly ? "Safe picks only: on" : "Safe picks only: off"}</button>
        ${c.type !== "cricket" && c.safeOnly ? `<button class="btn safe-toggle" data-act="core" aria-pressed="${!!c.coreRule}" title="Players priced above ${money(coreThreshold(c))} must have played every recent game, 25+ minutes a game">${c.coreRule ? "Core players 25+ min: on" : "Core players 25+ min: off"}</button>` : ""}
        <button class="btn" data-act="order">${lineupOrder === "h2h" ? "Order: best 1v1 first" : "Order: projected points"}</button>
        <button class="btn" data-act="copy">Copy lineups</button>
        <button class="btn" data-act="add">Update player list</button>
        <button class="btn quiet" data-act="remove">Remove</button>
      </div>
    </div>
    ${safeNotice(c)}
    ${c.type === "cricket" ? cricketNotice(c) : ""}
    ${c.lineups.length ? h2hPanel(c, plan) : ""}
    <div class="lineups">${c.lineups.length ? (lineupOrder === "h2h" && plan ? plan.rows.map(r => r.k) : c.lineups.map((_, k) => k)).map(k => lineupCard(c, c.lineups[k], k, plan)).join("") :
      `<p>No valid lineup. Check the contest type, and that enough players aren't locked out.</p>`}</div>
    <div class="more">
      <button class="btn sport" data-act="more">Give me 3 more</button>
      <span>Each new lineup differs from all earlier ones by at least ${c.minDiff} player${c.minDiff > 1 ? "s" : ""}.</span>
    </div>
    <details class="all">
      <summary>Every player's projection (${c.proj.length})</summary>
      <p>Tick Lock to force a player into every lineup, or Leave out to drop him.${c.safeOnly ? " Players marked not safe are left out; tick Allow to let one back in." : ""} Then rebuild.</p>
      <div class="tablewrap"><table>
        <thead><tr><th>Lock</th><th>Leave out</th>${c.safeOnly ? "<th>Allow</th>" : ""}<th>Player</th><th>Team</th><th>Status</th>${c.type === "cricket" ? '<th class="n">Chance to play</th>' : ""}<th class="n">Salary</th><th class="n">Proj.</th><th class="n">Pts per $1k</th><th class="n">In lineups</th><th>Safe?</th></tr></thead>
        <tbody>${[...c.proj].sort((a, b) => b.proj - a.proj).map(p => `
          <tr class="${p.out ? "out" : c.safeOnly && c.risky.includes(p.name) ? "risky" : ""}">
            <td><input type="checkbox" data-act="lock" data-name="${esc(p.name)}" ${c.locked.includes(p.name) ? "checked" : ""} ${p.out ? "disabled" : ""} aria-label="Lock ${esc(p.name)}"></td>
            <td><input type="checkbox" data-act="excl" data-name="${esc(p.name)}" ${c.excluded.includes(p.name) ? "checked" : ""} ${p.out ? "disabled" : ""} aria-label="Leave out ${esc(p.name)}"></td>
            ${c.safeOnly ? `<td>${p.safety && !p.safety.safe && !p.out ? `<input type="checkbox" data-act="allow" data-name="${esc(p.name)}" ${c.allowed.includes(p.name) ? "checked" : ""} aria-label="Allow ${esc(p.name)} anyway">` : ""}</td>` : ""}
            <td><button class="link" data-act="player" data-name="${esc(p.name)}">${esc(p.name)}</button> <small>${esc(p.positions.join("/"))}</small>${p.info?.minutesDown ? ` <span class="mdown" title="Last ${p.info.minutesDown.games.length === 2 ? "two games" : "game"}: ${p.info.minutesDown.games.map(g => g.min).join(" and ")} minutes, usually ${p.info.minutesDown.usual}">Minutes down</span>` : ""}</td>
            <td>${esc(p.team)}${p.teamGuess ? "?" : ""}${p.opp ? " v " + esc(p.opp) : ""}</td><td>${esc(p.status)}</td>${c.type === "cricket" ? `<td class="n">${Math.round(p.pPlay * 100)}%</td>` : ""}
            <td class="n">${money(p.salary)}</td><td class="n">${p.out ? "Out" : f1(p.proj)}</td>
            <td class="n">${p.out ? "" : f1(p.proj / p.salary * 1000)}</td><td class="n">${inCount.get(p.name) || ""}</td>
            <td class="safe-cell">${p.out ? "" : p.safety?.safe ? '<span class="ok">Yes</span>' : `<span class="no">No</span> <small>${esc(p.safety?.reason || "")}</small>`}</td>
          </tr>`).join("")}</tbody></table></div>
      <button class="btn primary" data-act="rebuild" style="margin-top:12px">Rebuild lineups</button>
    </details>`;
}

// Single NBA game: who recent results say should win, and by roughly how much
function favouriteTxt(c) {
  const b = ball(c);
  if (c.type === "cricket" || c.games.length !== 1 || !b.hist) return "";
  const g = c.players[0]?.game; if (!g) return "";
  const m = expectedMargin(b.hist, g.home, g.away, g.homeUnknown ? null : g.home, Math.floor(Date.parse(b.date + "T00:00:00Z") / 86400000));
  if (m == null) return "";
  return Math.abs(m) < 1.5 ? " On recent results it's close to even." : ` On recent results ${m > 0 ? g.home : g.away} should win by about ${Math.round(Math.abs(m))}.`;
}

function cashLineOf(c) {
  if (c.cashLine > 0) return { value: c.cashLine, basis: "yours" };
  const l = learnedCashLine(S.results, sportOf(c), c.type, c.label);
  return l ? { value: l.value, basis: l.basis, n: l.n } : null;
}
function oppOf(c) {
  if (c.oppScore > 0) return { value: c.oppScore, basis: "yours" };
  const l = learnedOpponent(S.results, c.type);
  if (l) return { value: l.value, basis: "logged", n: l.n };
  const cl = cashLineOf(c), L = c.lineups[0];
  if (!cl || !L) return null;
  // No 1v1s logged yet: assume a strong opponent, only a little below the top-20% cash line (deliberately cautious)
  const sd = lineupOutlook(L, sportOf(c), c.type).sd;
  return { value: Math.round((cl.value - 0.25 * sd) * 2) / 2, basis: "estimated" };
}
function cashLineField(c) {
  const cl = cashLineOf(c), op = oppOf(c);
  const hint = !cl ? "Enter the lowest score that got paid in this kind of contest to see each lineup's chance of cashing."
    : cl.basis === "yours" ? "Each lineup shows its chance of beating this score."
    : `Typical for ${cl.basis}, from ${cl.n} contest${cl.n > 1 ? "s" : ""} you've logged. Change it if you know better.`;
  const ohint = !op ? "Your typical 1v1 opponent's score. Leave it blank and Tip-Off estimates it from the cash line."
    : op.basis === "yours" ? "Each lineup shows its chance of beating a 1v1 opponent who scores about this."
    : op.basis === "logged" ? `From the ${op.n} 1v1${op.n > 1 ? "s" : ""} you've logged.`
    : "Estimated from the cash line until you log some 1v1s.";
  return `<div class="cashline"><label>Score needed to cash <input type="number" inputmode="decimal" step="0.5" id="cashline" value="${cl ? Math.round(cl.value * 10) / 10 : ""}" placeholder="e.g. 290"></label>
    <span>${hint}</span></div>
    <div class="cashline"><label>Typical 1v1 opponent <input type="number" inputmode="decimal" step="0.5" id="oppscore" value="${op ? Math.round(op.value * 10) / 10 : ""}" placeholder="e.g. 270"></label>
    <span>${ohint}</span></div>`;
}

// ---------- 1v1 plan ----------
// Draftstars pays $3.80 on a $2 1v1, so you need about 53% to break even. Only lineups at 60%+ get entries,
// which leaves room for the model being a bit optimistic.
const H2H_PAYOUT = 1.9, H2H_EVEN = 1 / H2H_PAYOUT, H2H_MIN = 0.6;
const ORDER_KEY = "tipoff.order";
let lineupOrder = (() => { try { return localStorage.getItem(ORDER_KEY) || "h2h"; } catch { return "h2h"; } })();

function h2hPlan(c) {
  const op = oppOf(c);
  if (!op || !c.lineups.length) return null;
  const rows = c.lineups.map((L, k) => ({ k, L, p: lineupOutlook(L, sportOf(c), c.type).h2h(op.value), n: 0 }))
    .sort((a, b) => b.p - a.p || b.L.proj - a.L.proj);
  const count = Math.max(0, Math.min(100, Math.round(c.h2hCount ?? 4))), stake = c.h2hStake > 0 ? c.h2hStake : 2;
  const ok = rows.filter(r => r.p >= H2H_MIN);
  if (ok.length && count) {
    // split in proportion to each lineup's edge over break-even, but with 2+ good lineups no single one takes more
    // than half the entries, so one player not playing can't sink the whole night
    const cap = ok.length >= 2 ? Math.ceil(count / 2) : count;
    const edge = ok.map(r => r.p - H2H_EVEN), total = edge.reduce((a, b) => a + b, 0);
    const want = ok.map((r, i) => count * edge[i] / total);
    ok.forEach((r, i) => (r.n = Math.min(cap, Math.floor(want[i]))));
    let left = count - ok.reduce((a, r) => a + r.n, 0);
    // hand out the rest: lineups with none yet first, then by largest leftover share
    while (left > 0) {
      const open = ok.map((r, i) => ({ r, i })).filter(x => x.r.n < cap);
      if (!open.length) break;
      open.sort((a, b) => (a.r.n === 0) !== (b.r.n === 0) ? (a.r.n === 0 ? -1 : 1) : (want[b.i] - b.r.n) - (want[a.i] - a.r.n));
      open[0].r.n++; left--;
    }
  }
  const used = rows.reduce((a, r) => a + r.n, 0);
  const wins = rows.reduce((a, r) => a + r.n * r.p, 0);
  return { op, rows, count, stake, used, wins, profit: rows.reduce((a, r) => a + r.n * (r.p * H2H_PAYOUT - 1) * stake, 0),
           worst: Math.max(0, ...rows.map(r => r.n)) * stake, best: rows[0] };
}

function h2hPanel(c, plan) {
  if (!plan) return `<section class="plan"><h2>1v1 plan</h2><p class="pnote">Enter the score needed to cash, or a typical 1v1 opponent's score, and Tip-Off will suggest which lineups to put into your 1v1s.</p></section>`;
  const { op, rows, count, stake, used } = plan;
  const opTxt = `${Math.round(op.value)} points${op.basis === "estimated" ? " (estimated)" : op.basis === "logged" ? " (from your logged 1v1s)" : ""}`;
  return `<section class="plan">
    <div class="phead"><h2>1v1 plan</h2>
      <label>1v1s to enter <input type="number" min="0" max="100" step="1" inputmode="numeric" id="h2hcount" value="${count}"></label>
      <label>Stake each <span class="dollar"><input type="number" min="0.5" step="0.5" inputmode="decimal" id="h2hstake" value="${stake}"></span></label>
    </div>
    <ol class="prows">${rows.map(r => `<li class="${r.n ? "" : "skip"}">
      <span class="pl">Lineup ${r.k + 1}</span>
      <span class="pp ${r.p >= H2H_MIN ? "good" : r.p >= H2H_EVEN ? "ok" : "low"}">${Math.round(r.p * 100)}%</span>
      <span class="pn">${r.n ? `${r.n} × 1v1` : r.p >= H2H_MIN ? "Not needed" : "Skip"}</span></li>`).join("")}</ol>
    <p class="pnote">${!count ? "Set how many 1v1s you want to play." : !used
      ? `None of these lineups reaches ${Math.round(H2H_MIN * 100)}% against an opponent scoring about ${opTxt}. Sitting this slate out is a fair call.`
      : `Against an opponent scoring about ${opTxt}, expect around ${plan.wins.toFixed(1)} wins from ${used}, roughly ${plan.profit >= 0 ? "+" : "−"}$${Math.abs(plan.profit).toFixed(2)} on $${(used * stake).toFixed(2)} if these chances hold.
         If one lineup has a bad night you lose its entries, up to $${plan.worst.toFixed(2)}.${used < count ? ` Only ${used} of ${count} are suggested: the rest would go into lineups below ${Math.round(H2H_MIN * 100)}%.` : ""}`}</p>
  </section>`;
}

// ---------- pre-entry check: everything worth a second look before entering this lineup ----------
// fail = a real reason not to enter as is; warn = worth checking the news first. Pure read-out: changes no picks.
function lineupChecks(c, L) {
  const out = [], add = (level, text) => out.push({ level, text });
  const nm = (ps) => ps.map(p => p.name).join(", ");
  const cric = c.type === "cricket";
  const sc = sportOf(c) === "nbl" ? 40 / 48 : 1, m = (v) => Math.round(v * sc);
  // 1. injury tags and Safe picks
  const tagged = L.players.filter(p => /(^|\s)(O|OUT|Q|D|GTD|DTD|INJ|P|NS)(\s|$)/.test(p.status || ""));
  if (tagged.length) add("fail", `Injury tag on ${tagged.map(p => `${p.name} (${p.status})`).join(", ")}`);
  const unsafe = L.players.filter(p => p.safety && !p.safety.safe && !tagged.includes(p));
  if (unsafe.length) add("fail", `Not safe picks (let back in by hand or Safe picks off): ${unsafe.map(p => `${p.name}, ${p.safety.reason}`).join("; ")}`);
  if (!cric) {
    // 2. back from injury
    // first 3 games back: a problem (Safe picks leaves them out); games 4-6 back: worth a look
    const back = L.players.filter(p => p.avail?.back), bw = (p) => `${p.name} (game ${p.avail.back.gamesBack + 1} back after missing ${p.avail.back.layoff})`;
    const backF = back.filter(p => p.avail.back.gamesBack <= 3), backW = back.filter(p => p.avail.back.gamesBack > 3);
    if (backF.length) add("fail", `Just back from injury: ${backF.map(bw).join(", ")}`);
    if (backW.length) add("warn", `Recently back from injury: ${backW.map(bw).join(", ")}`);
    if (!back.length) add("ok", "Nobody coming back from injury");
    // 3. captain and core players locked into big minutes
    const capP = L.players.find(p => p.slot === "CAPTAIN");
    // a missed game (rest, a knock) is worth a look; short minutes are a real problem
    const sev = (p) => p.core.missedOnly ? "warn" : "fail";
    if (capP) capP.core && !capP.core.ok ? add(sev(capP), `Captain ${capP.name}: ${capP.core.reason}`) : add("ok", `Captain ${capP.name} plays big minutes every game`);
    const line = coreThreshold(c);
    const core = L.players.filter(p => p.slot !== "CAPTAIN" && p.salary >= line && p.core && !p.core.ok);
    for (const level of ["fail", "warn"]) { const g = core.filter(p => sev(p) === level);
      if (g.length) add(level, `Core player${g.length > 1 ? "s" : ""} (over ${money(line)}): ${g.map(p => `${p.name}, ${p.core.reason}`).join("; ")}`); }
    if (!core.length) add("ok", `Players over ${money(line)} all play ${m(25)}+ minutes every game`);
    // 4. everyone else: at least 20 minutes a game when he plays
    const low = L.players.filter(p => p.avail && p.avail.minPlayed < 20 * sc && !unsafe.includes(p));
    if (low.length) add("warn", `Under ${m(20)} minutes a game: ${low.map(p => `${p.name} (${Math.round(p.avail.minPlayed)})`).join(", ")}`);
    else add("ok", `Everyone averages ${m(20)}+ minutes`);
    const md = L.players.filter(p => p.info?.minutesDown);
    if (md.length) add("warn", `Minutes down lately: ${nm(md)}`);
    const noHist = L.players.filter(p => !p.info);
    if (noHist.length) add("warn", `No stats found for ${nm(noHist)} (using Draftstars' average)`);
    // 5. starting lineups announced?
    if (!c.players.some(p => /(^|\s)(S|ES)(\s|$)/.test(p.status || ""))) add("warn", "No starting lineups on Draftstars yet: press Update player list closer to tip-off");
  }
  // 6. salary cap and stats freshness
  if (!c.cap && c.type === "nblsingle") add("warn", `Salary cap not found in your paste, assumed ${money(capOf(c))}`);
  if (sportOf(c) === "nba") {
    const age = S.latest ? (Date.parse(nyDate()) - Date.parse(S.latest)) / 86400000 : 0;
    age >= 2 ? add("fail", "Last night's NBA games aren't in the stats yet: check back in a few hours") : add("ok", "NBA stats are up to date");
  } else if (sportOf(c) === "nbl") {
    const teams = new Set(L.players.map(p => p.team));
    const gap = (S.nbl?.missing || []).filter(([, h, a]) => teams.has(h) || teams.has(a));
    gap.length ? add("fail", `NBL stats don't have ${gap.map(([, h, a]) => `${h} v ${a}`).join(", ")} yet`) : add("ok", "NBL stats have every recent game for these teams");
  }
  return out;
}

function checksBlock(c, L) {
  const ch = lineupChecks(c, L), fails = ch.filter(x => x.level === "fail"), warns = ch.filter(x => x.level === "warn");
  const head = fails.length ? `${fails.length} problem${fails.length > 1 ? "s" : ""} to fix before entering` : warns.length ? `Passed, ${warns.length} thing${warns.length > 1 ? "s" : ""} to check` : "All checks passed";
  const items = [...fails, ...warns, ...ch.filter(x => x.level === "ok")];
  return `<details class="checks ${fails.length ? "fail" : warns.length ? "warn" : "ok"}" ${fails.length ? "open" : ""}>
    <summary>Pre-entry check: ${head}</summary>
    <ul>${items.map(x => `<li class="${x.level}">${esc(x.text)}</li>`).join("")}</ul></details>`;
}

function lineupCard(c, L, k, plan) {
  const cap = capOf(c);
  const o = lineupOutlook(L, sportOf(c), c.type);
  const cl = cashLineOf(c), op = oppOf(c);
  const ch = cl ? o.chance(cl.value) : null;
  const hh = op ? o.h2h(op.value) : null;
  const entered = S.results.some(r => r.contestId === c.id && r.key === L.names.join("|"));
  const row = plan?.rows.find(r => r.k === k), best = plan && plan.best.k === k && plan.best.p >= H2H_MIN;
  return `<article class="lineup g${k % 3}">
    <div class="board">
      <span class="which">Lineup ${k + 1}${best ? `<i class="best">Best for 1v1</i>` : ""}<small>${money(L.salary)} of ${money(cap)}</small></span>
      <span class="score">${f1(L.proj)}<small>projected points</small></span>
    </div>
    <div class="cap" title="Salary used"><i style="width:${Math.min(100, L.salary / cap * 100)}%"></i></div>
    <div class="outlook">
      <span class="chips2">
        ${ch != null ? `<span class="chance ${ch >= 0.7 ? "good" : ch >= 0.5 ? "ok" : "low"}" title="Chance of beating the cash line in the full contest">Tournament <b>${Math.round(ch * 100)}%</b></span>` : ""}
        ${hh != null ? `<span class="chance ${hh >= H2H_MIN ? "good" : hh >= H2H_EVEN ? "ok" : "low"}" title="Chance of beating a typical 1v1 opponent. Break-even is about 53%.">1v1 <b>${Math.round(hh * 100)}%</b></span>` : ""}
      </span>
      <span class="range">Likely ${Math.round(o.low)}–${Math.round(o.high)}</span>
    </div>
    ${checksBlock(c, L)}
    ${L.players.map(p => `
      <button class="prow ${p.slot === "CAPTAIN" ? "captain" : ""} ${p.info?.minutesDown || p.coreWarn ? "mdn" : ""}" data-act="player" data-name="${esc(p.name)}" data-lineup="${k}">
        <span class="slot">${p.slot === "CAPTAIN" ? "CAP" : p.slot}</span>
        <span class="pname">${esc(p.name)}<em>${esc(p.team)}</em></span>
        <span class="pnum"><b>${f1(p.proj)}</b><span>${money(p.salary)}</span></span>
        <span class="why">${esc(c.type === "cricket" ? cricketShort(p, c.ranks) : shortReason(p, c, c.ranks, p.slot === "CAPTAIN"))}</span>
      </button>`).join("")}
    <div class="lfoot">
      <button class="btn" data-act="copyone" data-lineup="${k}">Copy</button>
      ${entered ? `<span class="entered">Logged in Results</span>` : `<button class="btn" data-act="enter" data-lineup="${k}">I entered this</button>`}
      ${row?.n ? `<span class="planned">Plan: ${row.n} × 1v1</span>` : ""}
    </div>
  </article>`;
}

function openPlayer(c, name, lineupIdx) {
  const L = lineupIdx != null ? c.lineups[lineupIdx] : null;
  const base = c.proj.find(p => p.name === name);
  const p = L ? L.players.find(q => q.name === name) : { ...base, slot: null };
  const cric = c.type === "cricket";
  const reasons = cric ? cricketRundown(p, c, c.ranks, L, capOf(c)) : rundown(p, c, c.ranks, L, capOf(c));
  if (base.coreWarn) reasons.splice(1, 0, `<b>Minutes not locked in:</b> he's priced as a core player, but ${esc(base.coreWarn)}. In single games Tip-Off doesn't leave these players out automatically (past results say it costs more than it saves), so check the news, or turn on <b>Core players 25+ min</b> to leave them out.`);
  if (base.safety && !base.out) reasons.splice(1, 0, base.safety.safe
    ? `<b>Safe pick:</b> ${esc(base.safety.reason)}.`
    : `<b>Not a safe pick:</b> ${esc(base.safety.reason)}.${c.safeOnly && c.risky.includes(base.name) ? " Safe picks only is leaving him out." : ""}`);
  const fs = cric ? cricketFactors(base) : factors(base);
  const adj = fs.filter(f => !f.base);
  const maxAdj = Math.max(1, ...adj.map(f => Math.abs(f.value)));
  const last5 = cric ? (base.snap?.recent || []).map(g => g.f) : base.info?.snap.last5 || [];
  const maxG = Math.max(10, ...last5);
  const title = L ? `Why he's in lineup ${lineupIdx + 1}` : "Rundown";
  $("#panel").innerHTML = `
    <button class="x" data-act="close" aria-label="Close">×</button>
    <h2>${esc(p.name)}</h2>
    <div class="meta">${esc(p.team)}${p.opp ? " v " + esc(p.opp) : ""}, ${esc(p.positions.join(" / "))}${p.slot === "CAPTAIN" ? ", picked as captain" : p.slot && p.positions.length > 1 ? `, picked at ${p.slot}` : ""}${p.status ? `. Draftstars status: ${esc(p.status)}` : ""}</div>
    <div class="stats">
      <div><b>${p.out ? "Out" : f1(p.proj)}</b>projected</div>
      <div><b>${money(p.salary)}</b>salary</div>
      <div><b>${p.out ? "–" : f1(p.proj / p.salary * 1000)}</b>pts per $1k</div>
    </div>
    <h3>${title}</h3>
    <ul class="reasons">${reasons.map(r => `<li>${r}</li>`).join("")}</ul>
    ${fs.length ? `<h3>How the projection is built${p.slot === "CAPTAIN" ? " (before the 1.5× captain bonus)" : ""}</h3>
      <div class="bars">
        <span>Starting point</span><span></span><span class="v">${f1(fs[0].value)}</span>
        ${adj.map(f => `<span>${esc(f.label)}</span>
          <span class="track"><i class="${f.value < 0 ? "neg" : ""}" style="${f.value < 0 ? "right:50%" : "left:50%"};width:${Math.abs(f.value) / maxAdj * 50}%"></i></span>
          <span class="v">${f.value >= 0 ? "+" : "−"}${f1(Math.abs(f.value))}</span>`).join("")}
        <span><b>${cric ? "If he plays" : "Projection"}</b></span><span></span><span class="v"><b>${f1(cric ? base.ifPlays : base.proj)}</b></span>
      </div>
      <p class="note">${cric ? "The starting point comes from his recent T20 form and his role (where he bats, how many overs he bowls). The bars show how this match moves him from there." : "The starting point comes from his averages, recent form, minutes and role. The bars show how tonight's game moves him from there."}</p>` : ""}
    ${last5.length ? `<h3>Last ${last5.length} ${cric ? "T20s" : "games"} (Draftstars points, oldest to newest)</h3>
      <div class="spark">${last5.map(v => `<div style="height:${Math.max(4, v / maxG * 100)}%"><span>${Math.round(v)}</span></div>`).join("")}</div>
      ${cric ? `<div class="spark-lbl">${(base.snap?.recent || []).map(g => `<span title="${esc(g.e)} v ${esc(g.vs)}">${esc(g.e)}</span>`).join("")}</div>` : ""}` : ""}`;
  $("#panel").dataset.sport = sportOf(c);
  $("#panel").classList.add("open"); $("#panel").setAttribute("aria-hidden", "false"); $("#scrim").classList.add("open");
  $("#panel .x").focus();
}
function closePlayer() { $("#panel").classList.remove("open"); $("#panel").setAttribute("aria-hidden", "true"); $("#scrim").classList.remove("open"); }

function safeNotice(c) {
  const n = c.risky.length;
  if (!c.safeOnly) return `<p class="notice">Safe picks only is off, so these lineups can include injured, questionable or fringe players. Turn it back on to leave them out.</p>`;
  if (!n) return "";
  const names = c.proj.filter(p => c.risky.includes(p.name)).sort((a, b) => b.proj - a.proj).slice(0, 4).map(p => p.name);
  return `<p class="notice safe">Safe picks only: <b>${n} player${n > 1 ? "s" : ""} left out</b> because of an injury tag, a recent return from injury, an unreliable role${c.coreRule ? " or core-player minutes not locked in" : ""} (${esc(names.join(", "))}${n > 4 ? " and others" : ""}).
    See why in the player table, where you can also allow any of them back in.</p>`;
}

function cricketNotice(c) {
  const announced = c.proj.some(p => p.pPlay === 1);
  return `<p class="notice">${announced ? "Teams are in: players not named in the XI are left out." :
    "Teams aren't announced yet, so each player's projection is weighted by his chance of playing. Re-paste the player list after the toss (about 30 minutes before the start) with <b>Update player list</b> for the most accurate lineups."}
    Cricket scores swing far more than NBA ones, so expect bigger ups and downs.</p>`;
}

function lineupText(c) {
  return c.label + "\n" + c.lineups.map((L, k) => `Lineup ${k + 1} (${f1(L.proj)} pts, ${money(L.salary)}): ` +
    L.players.map(p => `${p.slot === "CAPTAIN" ? "CAP" : p.slot} ${p.name}`).join(", ")).join("\n");
}

// ---------- events ----------
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (e.target.id === "scrim") return closePlayer();
  if (!b || b.tagName === "INPUT") return;
  const c = S.contests.find(x => x.id === S.current);
  switch (b.dataset.act) {
    case "select": S.current = b.dataset.id; S.view = "contest"; render(); break;
    case "results": S.view = "results"; render(); break;
    case "rfilter": S.rfilter = b.dataset.f; renderMain(); break;
    case "enter": openEnter(c, Number(b.dataset.lineup)); break;
    case "settle": {
      const card = b.closest(".scard"), r = S.results.find(x => x.id === b.dataset.rid);
      for (const inp of card.querySelectorAll("input[data-field]")) r[inp.dataset.field] = inp.value === "" ? null : Number(inp.value);
      if (r.won == null) { card.querySelector("input[data-field=won]").focus(); break; }
      if (r.dsScore == null) { const a = scoreOf(r); if (a != null) r.actual = a; }
      saveResults(S.results); render(); break;
    }
    case "reopen": { const r = S.results.find(x => x.id === b.dataset.rid); r.won = null; saveResults(S.results); render(); break; }
    case "delentry":
      if (b.dataset.armed) { S.results = S.results.filter(x => x.id !== b.dataset.rid); saveResults(S.results); render(); }
      else { b.dataset.armed = "1"; b.textContent = "Tap again to delete"; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = "Delete"; } }, 3000); }
      break;
    case "export": {
      const blob = new Blob([toCSV(S.results)], { type: "text/csv" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `tipoff-results-${sydDate()}.csv`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); break;
    }
    case "add":
      $("#error").textContent = ""; $("#ctype").value = "auto";
      if (c && b.closest(".tools")) { $("#cname").value = c.customLabel ? c.label : ""; $("#ctype").value = c.typeChoice; $("#mindiff").value = String(c.minDiff); }
      $("#add").showModal(); $("#paste").focus(); break;
    case "remove": S.contests = S.contests.filter(x => x !== c); S.current = S.contests[0]?.id ?? null; save(); render(); break;
    case "more": c.count += 3; solve(c); save(); render(); break;
    case "rebuild": solve(c); save(); render(); $("details.all")?.setAttribute("open", ""); break;
    case "player": openPlayer(c, b.dataset.name, b.dataset.lineup != null ? Number(b.dataset.lineup) : null); break;
    case "close": closePlayer(); break;
    case "safe": c.safeOnly = !c.safeOnly; solve(c); save(); render(); break;
    case "core": c.coreRule = !c.coreRule; solve(c); save(); render(); break;
    case "order": lineupOrder = lineupOrder === "h2h" ? "proj" : "h2h"; try { localStorage.setItem(ORDER_KEY, lineupOrder); } catch { /* ignore */ } renderMain(); break;
    case "copyone": {
      const L = c.lineups[Number(b.dataset.lineup)];
      const txt = L.players.map(p => `${p.slot === "CAPTAIN" ? "CAP" : p.slot} ${p.name}`).join("\n");
      try { await navigator.clipboard.writeText(txt); b.textContent = "Copied"; } catch { b.textContent = "Copy failed"; }
      setTimeout(() => (b.textContent = "Copy"), 1500); break;
    }
    case "copy":
      try { await navigator.clipboard.writeText(lineupText(c)); b.textContent = "Copied"; } catch { b.textContent = "Copy failed"; }
      setTimeout(() => (b.textContent = "Copy lineups"), 1500); break;
  }
});
document.addEventListener("change", (e) => {
  const t = e.target, c = S.contests.find(x => x.id === S.current);
  if (!c || !t.dataset?.act) return;
  const list = t.dataset.act === "lock" ? c.locked : t.dataset.act === "excl" ? c.excluded : t.dataset.act === "allow" ? c.allowed : null;
  if (!list) return;
  const i = list.indexOf(t.dataset.name);
  if (t.checked && i < 0) list.push(t.dataset.name);
  if (!t.checked && i >= 0) list.splice(i, 1);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePlayer(); });
document.addEventListener("change", async (e) => {
  if (e.target.id === "h2hcount" || e.target.id === "h2hstake") {
    const c = S.contests.find(x => x.id === S.current); if (!c) return;
    const v = Number(e.target.value);
    if (e.target.id === "h2hcount") c.h2hCount = v >= 0 ? Math.round(v) : 4; else c.h2hStake = v > 0 ? v : 2;
    save(); renderMain();
  }
  if (e.target.id === "cashline" || e.target.id === "oppscore") {
    const c = S.contests.find(x => x.id === S.current); if (!c) return;
    const v = Number(e.target.value); c[e.target.id === "cashline" ? "cashLine" : "oppScore"] = v > 0 ? v : null; save(); renderMain();
  }
  if (e.target.id === "import") {
    const f = e.target.files[0]; if (!f) return;
    try {
      const text = await f.text();
      if (isDraftstarsHistory(text)) {
        const { records, skipped } = fromDraftstarsHistory(text);
        const r = mergeDraftstars(S.results, records);
        saveResults(S.results); S.view = "results"; render();
        const bits = [`${r.added} new entr${r.added === 1 ? "y" : "ies"}`];
        if (r.linked) bits.push(`${r.linked} matched to lineups you logged`);
        if (r.dupes) bits.push(`${r.dupes} already here`);
        const sk = skipped.rapid + skipped.free + skipped.other;
        alertBox(`Draftstars history: ${bits.join(", ")}.${sk ? ` Skipped ${sk} (Rapid Fire, free or other sports).` : ""}`);
      } else {
        const incoming = fromCSV(text); const have = new Set(S.results.map(r => r.id));
        const added = incoming.filter(r => !have.has(r.id));
        S.results = [...S.results, ...added]; saveResults(S.results); render();
        alertBox(`Imported ${added.length} entr${added.length === 1 ? "y" : "ies"}${incoming.length - added.length ? ` (${incoming.length - added.length} already here)` : ""}.`);
      }
    } catch (err) { alertBox(err.message); }
    e.target.value = "";
  }
});
function alertBox(msg) { const el = document.createElement("div"); el.className = "toast"; el.textContent = msg; document.body.appendChild(el); setTimeout(() => el.remove(), 3500); }

// "I entered this": log a lineup in Results
let enterCtx = null;
function openEnter(c, k) {
  enterCtx = { c, k };
  $("#e-contest").value = c.label; $("#e-fee").value = $("#e-fee").value || ""; $("#e-n").value = "1"; $("#e-error").textContent = "";
  $("#e-format").value = /1v1|h2h|head/i.test(c.label) ? "h2h" : /double|triple|50.?50/i.test(c.label) ? "double" : "gpp";
  const row = h2hPlan(c)?.rows.find(r => r.k === k);
  if (row?.n && !/double|triple|50.?50|tournament|mini|gpp/i.test(c.label)) {
    $("#e-format").value = "h2h"; $("#e-n").value = String(row.n); $("#e-fee").value = String(c.h2hStake > 0 ? c.h2hStake : 2);
  }
  $("#enterdlg").showModal(); $("#e-fee").focus();
}
$("#e-save").addEventListener("click", () => {
  const { c, k } = enterCtx, L = c.lineups[k];
  const fee = Number($("#e-fee").value), n = Math.max(1, Math.round(Number($("#e-n").value) || 1));
  if (!(fee >= 0) || $("#e-fee").value === "") { $("#e-error").textContent = "Enter the entry fee (0 for a free contest)."; return; }
  const o = lineupOutlook(L, sportOf(c), c.type), cl = cashLineOf(c), op = oppOf(c), format = $("#e-format").value;
  S.results.push({
    id: String(Date.now()) + Math.random().toString(36).slice(2, 6), created: Date.now(), contestId: c.id, key: L.names.join("|"),
    gameDate: sportOf(c) === "nba" ? nyDate() : sydDate(), sport: sportOf(c), type: c.type, format, contest: $("#e-contest").value.trim() || c.label,
    fee, entries: n, proj: Math.round(L.proj * 10) / 10, sd: Math.round(o.sd * 10) / 10,
    chanceAtEntry: format === "h2h" ? (op ? Math.round(o.h2h(op.value) * 1000) / 1000 : null) : (cl ? Math.round(o.chance(cl.value) * 1000) / 1000 : null),
    cashLineAtEntry: format === "h2h" ? (op ? op.value : null) : (cl ? cl.value : null),
    actual: null, dsScore: null, cashLine: null, won: null,
    players: L.players.map(p => ({ name: p.name, slot: p.slot, pid: p.pid ?? null, id: p.id ?? null, proj: Math.round(p.proj * 10) / 10, salary: p.salary })),
  });
  saveResults(S.results); $("#enterdlg").close(); render();
});
$("#e-cancel").addEventListener("click", () => $("#enterdlg").close());
document.querySelectorAll("input[name=mode]").forEach(r => r.addEventListener("change", () => {
  const paste = document.querySelector("input[name=mode]:checked").value === "paste";
  $("#paste-box").hidden = !paste; $("#csv-box").hidden = paste;
}));
$("#open-add").addEventListener("click", () => { $("#error").textContent = ""; $("#cname").value = ""; $("#ctype").value = "auto"; $("#add").showModal(); $("#paste").focus(); });
$("#cancel-add").addEventListener("click", () => $("#add").close());
$("#build").addEventListener("click", build);
// Keep Draftstars' bold "own team" marker when pasting (it's only in the formatted copy, not the plain text)
$("#paste").addEventListener("paste", (e) => {
  const html = e.clipboardData?.getData("text/html");
  if (!html) return;
  try {
    const text = textFromClipboardHtml(html);
    if (/\$\d/.test(text)) { e.preventDefault(); $("#paste").value = text; }
  } catch (err) { console.warn("Formatted paste not readable, using plain text", err); }
});

init();
