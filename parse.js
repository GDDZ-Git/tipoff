// Read a Draftstars player list: either text copied from a contest's lineup page, or a CSV file.
import { normTeam, NBL_CODES } from "./core.js";

const SLOTS = ["PG", "SG", "SF", "PF", "C", "BAT", "BOW", "GRD", "FWD", "CTR"];
const STATUS_RE = /^(S|ES|O|OUT|Q|GTD|D|P|NS|INJ|IN)$/;
const GAME_RE = /^([A-Z]{2,4})\s*(@|VS\.?|V)\s*([A-Z]{2,4})(\s*\[([A-Z]{2,4})\])?$/i;   // optional [TEAM] = his own team
const POS_RE = /^(PG|SG|SF|PF|C|G|F|BAT|BOW|AR|ALL|WK|GRD|FWD|CTR)(\s*[\/(,]\s*(PG|SG|SF|PF|C|G|F|BAT|BOW|AR|ALL|WK|GRD|FWD|CTR)\)?)*$/;
const SALARY_RE = /^\$\s?\d{1,3}(,\d{3})*$|^\$\d+$/;
const OUT_CODES = ["O", "OUT", "INJ"];

export function parsePositions(p) {
  const out = [];
  for (const part of String(p).toUpperCase().split(/[\/,;| ()]+/)) {
    if (SLOTS.includes(part)) out.push(part);
    else if (part === "G") out.push("PG", "SG");
    else if (part === "F") out.push("SF", "PF");
    else if (part === "AR" || part === "ALL") out.push("BAT", "BOW");
    else if (part === "WK") out.push("BAT");
  }
  return [...new Set(out)];
}

export function parseGame(g) {
  const m = String(g || "").toUpperCase().match(/([A-Z]{2,4})\s*(@|VS\.?|V)\s*([A-Z]{2,4})/);
  if (!m) return null;
  return m[2] === "@" ? { away: normTeam(m[1]), home: normTeam(m[3]) } : { away: normTeam(m[3]), home: normTeam(m[1]) };
}

const num = (s) => { const v = parseFloat(String(s).replace(/[$,]/g, "")); return isFinite(v) ? v : NaN; };

// Text copied from the Draftstars lineup page (Ctrl+A, Ctrl+C).
export function parsePastedText(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const players = [];
  for (let i = 0; i < lines.length; i++) {
    if (!SALARY_RE.test(lines[i])) continue;
    let k = i - 1, status = "";
    const tags = [];
    while (k >= 0 && STATUS_RE.test(lines[k])) { tags.unshift(lines[k].toUpperCase()); k--; }   // e.g. "ES" then "Q"
    status = tags.includes("O") || tags.includes("OUT") ? "O" : tags.join(" ");
    if (k < 0 || !GAME_RE.test(lines[k])) continue;          // header numbers like "SALARY CAP $100,000"
    const game = parseGame(lines[k]);
    const ownTeam = (lines[k].match(GAME_RE) || [])[5]; k--;
    if (k < 0 || !POS_RE.test(lines[k])) continue;
    const positions = parsePositions(lines[k]); k--;
    if (k >= 0 && /^\d{1,3}$/.test(lines[k])) k--;           // small number Draftstars shows beside some names
    if (k < 0) continue;
    const name = lines[k];
    // AVG / FORM follow the salary (sometimes with labels)
    const after = [];
    for (let j = i + 1; j < Math.min(i + 6, lines.length) && after.length < 2; j++) {
      if (/^(AVG|FORM)$/i.test(lines[j])) continue;
      if (/^[‒–-]$/.test(lines[j])) { after.push(NaN); continue; }
      if (/^-?\d+(\.\d+)?$/.test(lines[j])) after.push(parseFloat(lines[j])); else break;
    }
    players.push({ name, positions, game, team: ownTeam ? normTeam(ownTeam) : undefined, status, out: OUT_CODES.includes(status),
                   salary: num(lines[i]), dsAvg: after[0], dsForm: after[1] });
  }
  const cricket = players.some(p => p.positions.includes("BAT") || p.positions.includes("BOW"));
  const single = /(^|\n)\s*FLEX\s*(\n|$)/i.test(text) || /CAP\s*\n\s*0 of 1/i.test(text);
  const title = (lines.find(l => /^(NBA|NBL|BBL|T20|CRICKET|WBBL)\s/i.test(l) && !GAME_RE.test(l)) || "").trim();
  const slotsM = text.match(/lineup\s*\(\s*\d+\s*\/\s*(\d+)\s*\)/i) || text.match(/(?:^|\n)\s*0\s*\/\s*(\d+)\s*(?:\n|$)/);   // "Lineup (0/6)", or "0/7" by Autofill
  const capM = text.match(/SALARY CAP\s*\n?\s*\$\s?([\d,]+)/i);
  return { players: dedupe(players), hint: cricket ? "cricket" : single ? "single" : null, sport: sportOfPlayers(players), title,
           slots: slotsM ? Number(slotsM[1]) : null, cap: capM ? num(capM[1]) : null };
}

// CSV with a header row. Column names are matched loosely.
const ALIASES = {
  id: ["player id", "playerid", "id"],
  name: ["name", "player", "player name", "playername", "full name", "nickname"],
  first: ["first name", "firstname", "first"], last: ["last name", "lastname", "surname", "last"],
  position: ["position", "pos", "positions", "player position"],
  salary: ["salary", "price", "cost", "player salary"],
  team: ["team", "tm", "team abbr", "team code", "club"],
  opponent: ["opponent", "opp", "vs", "against"],
  game: ["game", "match", "fixture", "matchup", "game info", "event"],
  status: ["status", "injury", "injury status", "playing status", "news", "lineup status"],
  avg: ["avg", "average", "fppg", "avg points", "average points", "points per game"],
  form: ["form", "recent form"],
};

function splitCSV(text) {
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}

export function parseCSV(text) {
  const rows = splitCSV(text);
  if (rows.length < 2) throw new Error("The CSV looks empty.");
  const header = rows[0].map(h => h.trim().toLowerCase());
  const col = {};
  for (const [key, names] of Object.entries(ALIASES)) {
    const idx = header.findIndex(h => names.includes(h));
    if (idx >= 0) col[key] = idx;
  }
  if (col.name == null && col.first != null && col.last != null) col.name = -1;
  const missing = ["name", "position", "salary"].filter(k => col[k] == null);
  if (missing.length) throw new Error(`Couldn't find column(s): ${missing.join(", ")}. Columns in the file: ${rows[0].join(", ")}`);
  if (col.game == null && !(col.team != null && col.opponent != null))
    throw new Error(`Need a 'game' column (like MEM @ POR), or 'team' and 'opponent'. Columns in the file: ${rows[0].join(", ")}`);
  const players = [];
  for (const r of rows.slice(1)) {
    const g = (k) => col[k] != null && col[k] >= 0 ? (r[col[k]] || "").trim() : "";
    const name = col.name === -1 ? `${g("first")} ${g("last")}`.trim() : g("name");
    if (!name) continue;
    const team = g("team") ? normTeam(g("team")) : "";
    let game = parseGame(g("game"));
    if (!game && team && g("opponent")) {
      const raw = g("opponent").trim(), opp = normTeam(raw.replace(/^(@|vs\.?|v)\s*/i, ""));
      if (/^@/.test(raw)) game = { away: team, home: opp };
      else if (/^(vs\.?|v)\s/i.test(raw)) game = { away: opp, home: team };
      else { const [a, b] = [team, opp].sort(); game = { away: a, home: b, homeUnknown: true }; }   // CSV doesn't say who's at home
    }
    if (!game) continue;
    const status = statusCodes(g("status"));
    players.push({ name, dsId: g("id") || undefined, positions: parsePositions(g("position")), game, team: team || undefined, status,
                   out: /(^|\s)(O|OUT)(\s|$)/.test(status), salary: num(g("salary")),
                   dsAvg: num(g("avg")), dsForm: num(g("form")) });
  }
  const cricket = players.some(p => p.positions.includes("BAT") || p.positions.includes("BOW"));
  return { players: dedupe(players), hint: cricket ? "cricket" : null, sport: sportOfPlayers(players), title: "" };
}

// NBL lists positions as GRD / FWD / CTR and uses NBL team codes
function sportOfPlayers(players) {
  if (players.some(p => p.positions.includes("BAT") || p.positions.includes("BOW"))) return "cricket";
  if (players.some(p => p.positions.some(s => s === "GRD" || s === "FWD" || s === "CTR"))) return "nbl";
  const teams = players.flatMap(p => [p.game?.home, p.game?.away]).filter(Boolean);
  if (teams.length && teams.every(t => NBL_CODES.has(t))) return "nbl";
  return null;
}

function dedupe(players) {
  const seen = new Set();
  return players.filter(p => { const k = p.name + "|" + p.salary; if (seen.has(k)) return false; seen.add(k); return true; });
}

// Decide contest type and fix captain-tab salaries for single-game contests.
export function prepareSlate(parsed, typeChoice = "auto") {
  const games = [...new Set(parsed.players.map(p => p.game.away + "@" + p.game.home))];
  let type = typeChoice;
  const nbl = parsed.sport === "nbl" || typeChoice === "nbl" || typeChoice === "nblsingle";
  const singleT = nbl ? "nblsingle" : "single", classicT = nbl ? "nbl" : "classic";
  const auto = parsed.hint === "cricket" ? "cricket" : parsed.hint === "single" || games.length === 1 ? singleT : classicT;
  // The page's own slot count wins: 6 = Captain + 5, 9 = NBA full night, 7 = NBL or cricket
  const bySlots = { 6: singleT, 9: "classic", 7: nbl ? "nbl" : "cricket" }[parsed.slots];
  const detected = bySlots || (parsed.hint ? auto : null);
  let corrected = null;
  if (type === "auto") type = detected || auto;
  else if (detected && detected !== type) { corrected = { from: type, to: detected }; type = detected; }
  if (type === "nbl" || type === "nblsingle") {        // NBA-style positions (from a CSV) -> NBL slots
    const map = { PG: "GRD", SG: "GRD", SF: "FWD", PF: "FWD", C: "CTR" };
    parsed.players.forEach(p => { p.positions = [...new Set(p.positions.map(s => map[s] || s))]; });
  }
  let captainTab = false;
  if (type === "single" || type === "nblsingle") {
    // Draftstars shows Captain salaries (1.5x) by default. Base salaries are multiples of 10,
    // so if every salary is a multiple of 15 we're almost certainly looking at the Captain tab.
    const sal = parsed.players.map(p => p.salary).filter(isFinite);
    captainTab = sal.length > 5 && sal.every(s => Math.round(s) % 15 === 0) && sal.some(s => Math.round(s) % 30 !== 0);
    if (captainTab) parsed.players.forEach(p => { p.salary = Math.round(p.salary / 1.5); });
  }
  return { ...parsed, type, games, captainTab, corrected, key: type + ":" + games.sort().join(",") };
}

// When copying from Draftstars, the formatted (HTML) version of the clipboard shows each player's own team in bold
// ("MLR vs PER" with MLR bold). Turn that HTML into the same lines as the plain text, adding "[MLR]" after the match.
export function textFromClipboardHtml(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const bold = (el) => {
    for (let e = el; e && e !== doc.body; e = e.parentElement) {
      if (/^(B|STRONG)$/.test(e.tagName)) return true;
      const w = (e.getAttribute("style") || "").match(/font-weight:\s*(\w+)/i);
      if (w) return w[1] === "bold" || Number(w[1]) >= 600;
    }
    return false;
  };
  const toks = [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.nodeValue.replace(/\s+/g, " ").trim();
    if (t) toks.push({ t, b: bold(n.parentElement) });
  }
  const lines = [];
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i], v = toks[i + 1], c = toks[i + 2];
    if (v && c && /^[A-Z]{2,4}$/.test(a.t) && /^(vs\.?|v|@)$/i.test(v.t) && /^[A-Z]{2,4}$/.test(c.t)) {
      const own = a.b && !c.b ? a.t : c.b && !a.b ? c.t : null;
      lines.push(`${a.t} ${v.t} ${c.t}` + (own ? ` [${own}]` : "")); i += 2;
    } else lines.push(a.t);
  }
  return lines.join("\n");
}

// Draftstars' CSV writes statuses out in words ("Expected Starter", "Questionable"); turn them into the page's short codes.
const STATUS_WORDS = [[/not playing|unavailable|suspended|ruled out|\bout\b|inactive/i, "O"], [/questionable/i, "Q"], [/doubtful/i, "D"],
  [/game.?time/i, "GTD"], [/day.?to.?day/i, "DTD"], [/probable/i, "P"], [/injur/i, "INJ"], [/expected starter|expected to start/i, "ES"],
  [/^(confirmed )?starter$|starting|\bstarter\b/i, "S"], [/^(playing|in|named|selected)$/i, "IN"]];
export function statusCodes(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^[A-Z]{1,3}( [A-Z]{1,3})*$/.test(s.toUpperCase()) && s.length <= 7 && !/^out$/i.test(s)) return s.toUpperCase();   // already codes
  const codes = [];
  for (const part of s.split(/[,;/|]+/)) {
    for (const [re, code] of STATUS_WORDS) if (re.test(part.trim())) { if (!codes.includes(code)) codes.push(code); if (code === "ES") break; }
  }
  if (codes.includes("ES") && codes.includes("S")) codes.splice(codes.indexOf("S"), 1);
  return codes.join(" ");
}
