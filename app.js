/* Desk Buddy: private, read-only investment research desk (daily leads, news briefing, insider filings, read-only paper book, deep-dives,
   scorecard vs SPY, watchlist)
   plus the paused forex Lab as an archive. Research notes only: no buy buttons, no broker links, no order code. */
const KEY_STORE = "deskbuddy_key";            // raw AES key, local to this device
const KDF_STORE = "deskbuddy_kdf";
const TABS = ["today", "news", "insider", "portfolio", "deepdives", "scorecard", "watchlist"];
const OLD_ROUTES = {home: "today", feed: "today", bots: "today", learn: "today"};
let DATA = null, ENVELOPE = null, UNLOCKED = false, OFFLINE = false, WL_FILTER = "all";
let ENTRANCE = true;                          // one entrance per launch / unlock
let CUR_TAB = null;

/* ---------- glossary (Lab archive terms only) ---------- */
const GLOSS = [
  ["R", "The amount a trade risked. +2R means it won twice what it risked. −1R means it lost exactly what it risked."],
  ["backtest", "Running an idea on past prices to see how it would have done."],
  ["lab", "Where forex ideas that passed the backtest traded a demo account with tiny bets. Paused."],
];
const TERMS = {}; GLOSS.forEach(([w, d]) => TERMS[w.toLowerCase()] = [w, d]);

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
// strip emoji that older data or builder text may still carry; the UI uses monochrome glyphs only
const plain = s => String(s ?? "").replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}\u{3030}]/gu, "").replace(/\s{2,}/g, " ").replace(/^[\s:,.-]+/, "").trim();
const MINUS = "−";
function money(v, sign) {
  v = Number(v) || 0;
  const a = Math.abs(v), s = sign ? (v > 0.004 ? "+" : v < -0.004 ? MINUS : "") : (v < -0.004 ? MINUS : "");
  return s + "$" + a.toLocaleString("en-US", {minimumFractionDigits: a >= 1000 ? 0 : 2, maximumFractionDigits: a >= 1000 ? 0 : 2});
}
function balHTML(v) {
  const s = (Number(v) || 0).toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const [d, c] = s.split(".");
  return (v < 0 ? MINUS : "") + "$" + d.replace("-", "") + `<span class="c">.${c}</span>`;
}
const signCls = v => v > 0.004 ? "up" : v < -0.004 ? "down" : "flat";
const fmtR = r => (r > 0 ? "+" : r < 0 ? MINUS : "") + Math.abs(r) + "R";
function ago(t) {
  const s = Math.max(0, (Date.now() - new Date(t)) / 1000);
  if (s < 90) return "just now"; if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " h ago";
  const d = Math.round(s / 86400); return d + (d === 1 ? " day ago" : " days ago");
}
/* Desk clock: every calendar day and time in the app is Pacific time (America/Los_Angeles), the same
   trading day build.py uses for day recaps and account.last_day. One rule, one helper. */
const DESK_TZ = "America/Los_Angeles";
const DAY_FMT = new Intl.DateTimeFormat("en-CA", {timeZone: DESK_TZ, year: "numeric", month: "2-digit", day: "2-digit"});
const deskDay = t => DAY_FMT.format(t instanceof Date ? t : new Date(t));          // "YYYY-MM-DD" in Pacific time
const dayNoon = d => new Date(d + "T20:00:00Z");                                     // a desk-day key as an instant inside that day
const shiftDay = (d, n) => deskDay(new Date(dayNoon(d).getTime() + n * 86400000));
const timeOf = t => new Date(t).toLocaleTimeString("en-US", {timeZone: DESK_TZ, hour: "numeric", minute: "2-digit"});
const shortDate = t => new Date(t).toLocaleDateString("en-US", {timeZone: DESK_TZ, month: "short", day: "numeric"});
function dayLabel(d, opts) {                                                         // d = "YYYY-MM-DD" desk day
  const today = deskDay(new Date());
  if (d === today) return "Today";
  if (d === shiftDay(today, -1)) return "Yesterday";
  return dayNoon(d).toLocaleDateString("en-US", Object.assign({timeZone: DESK_TZ, month: "short", day: "numeric"}, opts));
}
const dayKey = t => dayLabel(deskDay(t), {weekday: "long"});
function termify(html) {
  return html.replace(/\b(stop loss|profit target|win rate|spread|paper trade|safety brake|backtest|drawdown|edge|pip)\b/gi,
    m => `<span class="term" data-t="${esc(m.toLowerCase())}">${m}</span>`)
    .replace(/\b(the) (lab)\b/gi, `$1 <span class="term" data-t="lab">$2</span>`)
    .replace(/([+−-]?\d+(?:\.\d+)?R)\b/g, `<span class="term" data-t="r">$1</span>`);
}

/* ---------- motion ---------- */
const G = window.gsap || null;
let REDUCED = window.matchMedia ? matchMedia("(prefers-reduced-motion: reduce)").matches : false;
if (G) {
  G.matchMedia().add({reduce: "(prefers-reduced-motion: reduce)", full: "(prefers-reduced-motion: no-preference)"},
    ctx => { REDUCED = !!ctx.conditions.reduce; });
}
const moving = () => !!G && !REDUCED;
let VIEW_TWEENS = [];
const track = t => (VIEW_TWEENS.push(t), t);
function killView() { VIEW_TWEENS.forEach(t => t.kill()); VIEW_TWEENS = []; }

/* ---------- term tips ---------- */
document.addEventListener("click", e => {
  const t = e.target.closest(".term"), tip = $("#tip");
  if (t && TERMS[t.dataset.t]) {
    const [w, d] = TERMS[t.dataset.t];
    tip.innerHTML = `<b>${esc(w[0].toUpperCase() + w.slice(1))}</b>${esc(d)}`;
    tip.hidden = false;
    if (moving()) G.fromTo(tip, {autoAlpha: 0, y: 8}, {autoAlpha: 1, y: 0, duration: .2, ease: "power2.out"});
    clearTimeout(tip._t); tip._t = setTimeout(() => tip.hidden = true, 7000);
    e.stopPropagation();
  } else tip.hidden = true;
});
window.addEventListener("scroll", () => document.body.classList.toggle("scrolled", scrollY > 4), {passive: true});

/* ---------- crypto (AES-GCM envelope, PBKDF2-SHA256) ---------- */
function b64dec(s) {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
function b64enc(buf) {
  const u = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
}
function normPass(s) {
  return String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
async function deriveKey(pass, saltB64, iter) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(normPass(pass)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({name: "PBKDF2", salt: b64dec(saltB64), iterations: iter, hash: "SHA-256"},
    base, {name: "AES-GCM", length: 256}, true, ["decrypt"]);
}
async function importStoredKey() {
  const raw = localStorage.getItem(KEY_STORE);
  const meta = JSON.parse(localStorage.getItem(KDF_STORE) || "null");
  if (!raw || !meta) return null;
  if (!ENVELOPE || meta.salt !== ENVELOPE.salt || meta.iter !== ENVELOPE.iter) return null;
  return crypto.subtle.importKey("raw", b64dec(raw), {name: "AES-GCM"}, true, ["decrypt"]);
}
async function decryptWith(key) {
  const pt = await crypto.subtle.decrypt({name: "AES-GCM", iv: b64dec(ENVELOPE.iv)}, key, b64dec(ENVELOPE.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}
async function rememberKey(key) {
  const raw = await crypto.subtle.exportKey("raw", key);
  localStorage.setItem(KEY_STORE, b64enc(raw));
  localStorage.setItem(KDF_STORE, JSON.stringify({salt: ENVELOPE.salt, iter: ENVELOPE.iter}));
}
function lockApp() {
  localStorage.removeItem(KEY_STORE);
  localStorage.removeItem(KDF_STORE);
  localStorage.removeItem("deskbuddy_data"); // leftover plaintext from the first public version
  DATA = null; UNLOCKED = false; ENTRANCE = true;
  render({fade: true});
}
async function tryUnlock(pass) {
  const key = await deriveKey(pass, ENVELOPE.salt, ENVELOPE.iter);
  const data = await decryptWith(key);
  await rememberKey(key);
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) {} // best-effort: ask iOS not to evict the key
  DATA = data; UNLOCKED = true; ENTRANCE = true;
  localStorage.removeItem("deskbuddy_data");
  setFresh();
  if (!location.hash || route().tab === "lab") history.replaceState(null, "", "#today");
  render({fade: true});
}

/* ---------- loading ---------- */
function setFresh() {
  const el = $("#fresh");
  if (!UNLOCKED || !DATA) { el.textContent = ENVELOPE ? "Locked" : "Offline"; el.classList.remove("warn"); return; }
  const age = (Date.now() - new Date(DATA.generated_utc)) / 60000;
  el.textContent = (OFFLINE ? "Offline, updated " : "Updated ") + ago(DATA.generated_utc);
  el.classList.toggle("warn", OFFLINE || age > 45);
}
let LOADING = false, LOAD_AGAIN = false;
async function load() {               // one load at a time; a call during a load queues one trailing run
  if (LOADING) { LOAD_AGAIN = true; return; }
  LOADING = true;
  try { await loadOnce(); }
  finally {
    LOADING = false;
    if (LOAD_AGAIN) { LOAD_AGAIN = false; load(); }
  }
}
function kdfMatches() {
  try {
    const meta = JSON.parse(localStorage.getItem(KDF_STORE) || "null");
    return !!(meta && ENVELOPE && meta.salt === ENVELOPE.salt && meta.iter === ENVELOPE.iter);
  } catch (e) { return false; }
}
function keepKeyAfterError() {        // transient failure: keep the stored key, retry on the next load()
  if (UNLOCKED && DATA) { setFresh(); BOOTING = false; return; }
  UNLOCKED = false; DATA = null; setFresh(); render(BOOTING ? {fade: true} : {}); BOOTING = false;
}
async function loadOnce() {
  localStorage.removeItem("deskbuddy_data");
  let offline = false;
  try {
    const r = await fetch("data.json?t=" + Date.now(), {cache: "no-store"});
    if (!r.ok) throw new Error("data " + r.status);
    if (r.headers.get("X-Desk-Offline")) offline = true;   // service worker served the cached ciphertext
    ENVELOPE = await r.json();
    if (!ENVELOPE || !ENVELOPE.ct) throw new Error("bad envelope");
  } catch (e) {
    offline = true;
    // service worker may have the ciphertext cached under data.json
    try {
      const r = await fetch("data.json", {cache: "force-cache"});
      ENVELOPE = await r.json();
      if (!ENVELOPE || !ENVELOPE.ct) ENVELOPE = null;
    } catch (e2) { ENVELOPE = ENVELOPE || null; }
  }
  OFFLINE = offline;
  if (!ENVELOPE) { UNLOCKED = false; DATA = null; setFresh(); render(); BOOTING = false; return; }
  let key = null;
  try { key = await importStoredKey(); } catch (e) { return keepKeyAfterError(); }
  if (key) {   // null key = no key, or salt/iter changed (real rekey): lock below
    let fresh = null;
    try { fresh = await decryptWith(key); }
    catch (e) {
      // forget the key only for a wrong key: same salt/iter, OperationError twice in a row
      if (!(e && e.name === "OperationError") || !kdfMatches()) return keepKeyAfterError();
      try { fresh = await decryptWith(key); }
      catch (e2) {
        if (!(e2 && e2.name === "OperationError")) return keepKeyAfterError();
        localStorage.removeItem(KEY_STORE);
        localStorage.removeItem(KDF_STORE);
      }
    }
    if (fresh) {
      const same = UNLOCKED && DATA && DATA.generated_utc === fresh.generated_utc;
      DATA = fresh; UNLOCKED = true;
      setFresh();
      if (!same) render(BOOTING ? {fade: true} : {});
      BOOTING = false;
      return;
    }
  }
  UNLOCKED = false; DATA = null; setFresh(); render(BOOTING ? {fade: true} : {}); BOOTING = false;
}

/* ---------- glyphs ---------- */
const GLYPH = {
  win: '<path d="M7 17 17 7M9 7h8v8"/>', loss: '<path d="M7 7l10 10M17 9v8H9"/>', open: '<path d="M12 5v14M5 12h14"/>',
  halt: '<path d="M9 6v12M15 6v12"/>', research: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3"/>',
  promote: '<path d="M12 19V5M6 11l6-6 6 6"/>', recap: '<path d="M6 20v-8M12 20V5M18 20v-11"/>',
  hello: '<circle cx="12" cy="12" r="3.5"/>', check: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  retire: '<path d="M6 12h12"/>',
};
const glyph = k => `<span class="glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${GLYPH[k] || GLYPH.hello}</svg></span>`;
const CHEV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
const LOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/></svg>';

/* ---------- chart width ---------- */
function chartWidth() {
  const v = $("#view"), cs = getComputedStyle(v);
  return Math.max(280, Math.min(560, v.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) + 8));
}

/* ---------- invest helpers ---------- */
const INV = () => (DATA && DATA.invest) || {leads: [], deepdives: [], scorecard: [], queue: [], watchlist: {groups: []}};
const BACK_ICO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>';
const DOC_ICO = '<svg class="doc" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1-1.5ZM14 3.5V8h4M9 12.5h6M9 16h4"/></svg>';
const OUT_ICO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 5h5v5M19 5l-8 8M17 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4"/></svg>';
function pct(v) {
  if (v == null || isNaN(v)) return "—";
  const r = Math.round(Number(v) * 10) / 10;
  return (r > 0 ? "+" : r < 0 ? MINUS : "") + Math.abs(r).toFixed(1) + "%";
}
const pctCls = v => v == null ? "flat" : (Math.round(v * 10) / 10 > 0 ? "up" : Math.round(v * 10) / 10 < 0 ? "down" : "flat");
const price = v => v == null ? "—" : "$" + Number(v).toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 2});
const dateShort = d => d ? dayNoon(d).toLocaleDateString("en-US", {timeZone: DESK_TZ, month: "short", day: "numeric"}) : "";
const dateLong = d => d ? dayNoon(d).toLocaleDateString("en-US", {timeZone: DESK_TZ, month: "short", day: "numeric", year: "numeric"}) : "";
const VERDICT = {watch: ["Watch", "Keep an eye on it."], study: ["Study", "Read more before deciding."], pass: ["Pass", "Not worth more time now."]};
const verdictTag = v => `<span class="vd ${v ? "vd-" + esc(v) : "vd-none"}">${v ? VERDICT[v][0] : "No verdict yet"}</span>`;
// inline markdown for note text: escape first, then bold, code and UNVERIFIED marks. No links are ever made from note text.
const md = s => esc(plain(s)).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>")
  .replace(/\bUNVERIFIED\b/g, '<span class="unv">Unverified</span>');
// lead source links: public reading sources only (X posts and government filing sites), never anything else
const SAFE_HOSTS = /^(?:(?:www\.)?(?:x|twitter)\.com|(?:[\w-]+\.)*(?:sec|house|senate)\.gov|fred\.stlouisfed\.org)$/i;
function safeUrl(u) {
  try { const x = new URL(u); return x.protocol === "https:" && SAFE_HOSTS.test(x.hostname) ? x.href : null; } catch (e) { return null; }
}
function nextScan() {
  const now = new Date(), wd = d => dayNoon(d).getUTCDay();
  const today = deskDay(now), hour = +now.toLocaleString("en-US", {timeZone: DESK_TZ, hour: "numeric", hour12: false});
  if (wd(today) >= 1 && wd(today) <= 5 && hour < 11) return "this morning";
  let d = shiftDay(today, 1);
  while (wd(d) === 0 || wd(d) === 6) d = shiftDay(d, 1);
  return d === shiftDay(today, 1) ? "tomorrow morning" : dayNoon(d).toLocaleDateString("en-US", {timeZone: DESK_TZ, weekday: "long"}) + " morning";
}
const notAdvice = `<p class="foot">Research notes, not advice. You make every money decision.</p>`;

/* ---------- Today: daily leads ---------- */
const DISP = {queue: "Queued for a note", covered: "Already has a note", ignore: "Noted, no action", other: ""};
function leadItem(it, id) {
  const url = safeUrl(it.url);
  const meta = [it.source ? esc(plain(it.source)) : "", it.post_date ? "posted " + esc(dateShort(it.post_date)) : "",
    it.lag !== null && it.lag !== undefined && it.lag !== "" ? (String(it.lag) === "0" ? "same day" : esc(it.lag) + (/^\d+$/.test(String(it.lag)) ? (it.lag === "1" ? " day late" : " days late") : "")) : ""].filter(Boolean);
  const disp = it.disp_key ? DISP[it.disp_key] || plain(it.disposition) : (it.disposition ? plain(it.disposition) : "");
  const m = url ? mediaOf(it.url, url) : {}, mono = monoOf(it.source || hostOf(url), url);
  return `<article class="lead ent${url ? " card" : ""}"${id ? ` id="${esc(id)}"` : ""}>
    <div class="lead-top"><span class="tk">${esc(plain(it.topic))}</span>${disp ? `<span class="disp d-${esc(it.disp_key || "other")}">${esc(disp)}</span>` : ""}</div>
    <div class="nc-row"><div class="nc-body">${it.what ? `<p class="lead-what">${md(it.what)}</p>` : ""}
    ${it.why ? `<p class="lead-why">${md(it.why)}</p>` : ""}</div>${url && httpsOnly(m.img) ? thumbHTML(m, mono, "t-sq") : ""}</div>
    ${it.verify ? `<p class="lead-check"><span>Check</span>${md(it.verify)}</p>` : ""}
    ${(it.notes || []).map(n => `<p class="lead-note">${md(n)}</p>`).join("")}
    <div class="lead-meta"><span>${meta.join(" · ")}</span>${url ? `<a class="src pill stretch" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${httpsOnly(m.img) ? "" : favTile(m.fav, mono, "t-xs")}Open post${OUT_ICO}<span class="sr"> (opens in a new tab)</span></a>` : ""}</div>
  </article>`;
}
/* ---------- Today: research ranking (invest/signals.csv). A research ranking, not trade signals. ---------- */
const SIGNALS = () => (DATA && DATA.signals) || {present: false, rows: []};
const leadTicker = it => { const m = String(it && it.topic || "").trim().match(/^\$?([A-Z][A-Z0-9]{0,5}(?:[.\-][A-Z0-9]{1,3})?)\b/); return m ? m[1] : null; };
const SRC_LABEL = {insider_buy: "Form 4", insider_buy_10b51: "Form 4, 10b5-1 plan", form4: "Form 4", insider: "Form 4", "13f_add": "13F", "13f": "13F",
  congress_buy: "Congress", congress: "Congress", dd_study: "Note", dd_watch: "Note", dd_pass: "Note", dd: "Note",
  fundamentals_pos: "Fundamentals", fundamentals: "Fundamentals", news: "News"};
function srcChips(src) {
  const seen = new Set(), out = [];
  (src || []).forEach(t => {
    const l = SRC_LABEL[t] || String(t).replace(/[_-]+/g, " ").replace(/\b(buy|sell|order)s?\b/gi, "").replace(/\s+/g, " ").trim().replace(/^./, c => c.toUpperCase());
    if (l && !seen.has(l)) { seen.add(l); out.push(`<span class="schip">${esc(l)}</span>`); }
  });
  return out.join("");
}
const freshLbl = d => d == null ? "" : d === 0 ? "Today" : d === 1 ? "1 day old" : `${d} days old`;
function sigRow(r, leadIds) {
  const d = ddFor(r.ticker), lead = !d && leadIds[r.ticker];
  const tk = d ? `<a class="sig-tk" href="#dd/${encodeURIComponent(d.id)}" aria-label="${esc(r.ticker)}: open the deep-dive">${esc(r.ticker)}</a>`
    : lead ? `<button class="sig-tk" type="button" data-jump="${esc(lead)}" aria-label="${esc(r.ticker)}: jump to the lead">${esc(r.ticker)}</button>`
    : `<span class="sig-tk plain">${esc(r.ticker)}</span>`;
  const meta = [r.dd_verdict ? verdictTag(r.dd_verdict) : "", r.freshness_days != null ? `<span class="sig-fresh num">${esc(freshLbl(r.freshness_days))}</span>` : ""].filter(Boolean).join("");
  return `<li class="sig">
    <div class="sig-top">${tk}<span class="sig-meta">${meta}</span>
      <span class="sig-score"><span class="sig-bar" aria-hidden="true"><i style="transform:scaleX(${(r.score / 100).toFixed(2)})"></i></span><b class="num"><span class="sr">Score </span>${r.score}<span class="sr"> of 100</span></b></span></div>
    ${r.reason ? `<button class="sig-why" type="button" aria-expanded="false">${esc(plain(r.reason))}</button>` : ""}
    ${(r.sources || []).length ? `<div class="schips" aria-label="Sources">${srcChips(r.sources)}</div>` : ""}
  </li>`;
}
function signalsSec(leadIds) {
  const S = SIGNALS(), rows = S.rows || [];
  const head = `<h2 class="sec ent" id="sig-h">Research ranking</h2>`;
  if (!rows.length) return `<section class="sigs" aria-labelledby="sig-h">${head}<p class="quiet ent">No research ranking yet.</p></section>`;
  const n = S.n_total || rows.length;
  return `<section class="sigs" aria-labelledby="sig-h">${head}
    <p class="sig-note ent">Research ranking, not trade signals. ${n > rows.length ? `Top ${rows.length} of ${n}` : `${rows.length} name${rows.length === 1 ? "" : "s"}`}${S.as_of ? `, scored ${esc(dateShort(S.as_of))}` : ""}. Scores are out of 100.</p>
    <ol class="siglist ent">${rows.map(r => sigRow(r, leadIds)).join("")}</ol></section>`;
}
function bindToday() {
  bindInsider();                                               // same in-page jump buttons as Insider
  $$(".sig-why").forEach(b => b.onclick = () => b.setAttribute("aria-expanded", b.getAttribute("aria-expanded") !== "true"));
}
function today() {
  const I = INV(), days = I.leads || [], latest = days[0];
  const fullDate = dayNoon(deskDay(new Date())).toLocaleDateString("en-US", {timeZone: DESK_TZ, weekday: "long", month: "long", day: "numeric"});
  const leadIds = {}, idFor = it => {                         // newest lead per ticker gets an anchor
    const t = leadTicker(it); if (!t || leadIds[t]) return null;
    return (leadIds[t] = "lead-" + t);
  };
  let body;
  if (!days.length) {
    body = `<div class="empty ent"><b>No leads yet.</b>The scan reads the daily sources each weekday morning. Next scan: ${esc(nextScan())}.</div>`;
  } else {
    body = days.map((d, i) => {
      const n = d.n_items || d.items.length;
      return `<h2 class="day ent">${esc(dayLabel(d.date, {weekday: "long"}))}<span>${n} lead${n === 1 ? "" : "s"}</span></h2>
        ${d.scanned && i === 0 ? `<p class="scanned ent">Scanned ${esc(plain(d.scanned))}</p>` : ""}
        <div class="leads">${d.items.length ? d.items.map(it => leadItem(it, idFor(it))).join("") : `<p class="quiet">Nothing worth noting.</p>`}</div>`;
    }).join("");
  }
  const sub = `${esc(fullDate)}. Leads tell us where to look, never what to own.`;
  const insD = (INSIDER().days || [])[0], insN = insD ? insD.n_items : 0;
  const dd = (I.deepdives || [])[0], sc = I.scorecard || [], ahead = sc.filter(r => r.excess != null && r.excess > 0).length;
  return `<h1 class="page-title ent">Today</h1><p class="page-sub ent">${sub}</p>${signalsSec(leadIds)}${body}
    <h2 class="sec ent">On the desk</h2>
    <ul class="ledger links ent">
      <li><a href="${dd ? "#dd/" + encodeURIComponent(dd.id) : "#deepdives"}"><span class="k">Latest note</span><span class="v">${dd ? `${esc(dd.ticker)} ${verdictTag(dd.verdict)}` : "None yet"}</span>${CHEV}</a></li>
      <li><a href="#insider"><span class="k">Insider filings</span><span class="v">${insN ? `<span class="num">${insN}</span> from ${esc(dateShort(insD.date))}` : "None yet"}</span>${CHEV}</a></li>
      <li><a href="#deepdives"><span class="k">Waiting for a note</span><span class="v num">${(I.queue || []).length}</span>${CHEV}</a></li>
      <li><a href="#scorecard"><span class="k">Picks vs SPY</span><span class="v">${sc.length ? `<span class="num">${ahead} of ${sc.length}</span> ahead` : "None yet"}</span>${CHEV}</a></li>
    </ul>${notAdvice}`;
}

/* ---------- Deep-dives: list + reader ---------- */
function ddRow(d) {
  return `<a class="ddrow ent" href="#dd/${encodeURIComponent(d.id)}">
    <span class="dd-main"><span class="dd-tk">${esc(d.ticker)}</span><span class="dd-co">${esc(plain(d.company || d.title || ""))}</span>
    <span class="dd-meta">${esc(dateLong(d.date))}${d.status && d.status !== "final" ? " · " + esc(d.status) : ""}</span></span>
    ${verdictTag(d.verdict)}${CHEV}</a>`;
}
function deepdives() {
  const I = INV(), list = I.deepdives || [], q = I.queue || [];
  return `<h1 class="page-title ent">Deep-dives</h1><p class="page-sub ent">Written research notes. Each one ends in watch, study or pass.</p>
    ${list.length ? `<div class="ddlist">${list.map(ddRow).join("")}</div>`
      : `<div class="empty ent"><b>No notes yet.</b>The weekly run turns 1 to 3 of the week's leads into full notes, with an upside case, a bear case and a verdict.</div>`}
    <h2 class="sec ent">Waiting for a note</h2>
    ${q.length ? `<ul class="ledger queue ent">${q.map(x => `<li><span class="k"><b>${esc(x.ticker)}</b>${x.source ? " · " + esc(plain(x.source)) : ""}${x.note ? `<small>${esc(plain(x.note))}</small>` : ""}</span><span class="v">${x.flagged ? "Flagged " + esc(dateShort(x.flagged)) : ""}</span></li>`).join("")}</ul>`
      : `<p class="quiet ent">The queue is empty.</p>`}${notAdvice}`;
}
function reader(id) {
  const d = (INV().deepdives || []).find(x => x.id === id);
  const back = "";                     // back control lives in the pinned top bar (#topback)
  if (!d) return `${back}<div class="empty"><b>This note isn't here.</b>It may have been renamed. Pick it from the list.</div>`;
  const vd = d.verdict ? VERDICT[d.verdict] : null;
  const srcs = (d.sources || []).map(x => ({...x, u: safeUrl(x.url) || newsUrl(x.url)})).filter(x => x.u);
  const block = b => b.k === "li" ? `<li>${md(b.t)}</li>` : b.k === "h" ? `<h4>${md(b.t)}</h4>` : b.k === "more" ? `<p class="trim">${esc(b.t)}</p>` : `<p>${md(b.t)}</p>`;
  const secHTML = s => {
    let out = "", inList = false;
    for (const b of s.blocks) {
      if (b.k === "li" && !inList) { out += "<ul>"; inList = true; }
      if (b.k !== "li" && inList) { out += "</ul>"; inList = false; }
      out += block(b);
    }
    return out + (inList ? "</ul>" : "");
  };
  return `${back}
  <article class="note">
    <header class="note-head ent"><h1>${esc(d.ticker)}</h1><p class="note-co">${esc(plain(d.company || ""))}</p>
      <p class="note-meta">${esc(dateLong(d.date))}${d.status ? " · " + esc(d.status[0].toUpperCase() + d.status.slice(1)) : ""}</p></header>
    <section class="verdict ent" aria-label="Verdict"><span class="lbl">Verdict</span>
      <div class="v-word">${vd ? vd[0] : "No verdict yet"}</div><p>${d.verdict_line ? md(d.verdict_line) : vd ? esc(vd[1]) : "The note is still being written."}</p></section>
    <div class="cases ent">
      <section class="case"><h2>Upside case</h2><p>${d.upside ? md(d.upside) : "Not written yet."}</p></section>
      <section class="case"><h2>Bear case</h2><p>${d.bear ? md(d.bear) : "Not written yet."}</p></section>
    </div>
    ${d.sections.filter(s => s.blocks.length).map(s => `<section class="nsec"><h3><span class="num">${s.n != null ? s.n : ""}</span>${esc(plain(s.title))}</h3>${secHTML(s)}</section>`).join("")}
    ${srcs.length ? `<section class="nsrc" aria-labelledby="nsrc-h"><h2 class="sec" id="nsrc-h">Sources</h2><ul class="srclist">${srcs.map(x => srcCard(x.u, x.url, x.label)).join("")}</ul></section>` : ""}
  </article>${notAdvice}`;
}

/* ---------- Scorecard: each flagged pick vs SPY since its flag date ---------- */
function scoreChart(rows) {
  const rs = rows.filter(r => r.excess != null);
  if (!rs.length) return "";
  const W = Math.round(chartWidth()) - 8, RH = 34, T = 8, H = T + rs.length * RH + 22, LBL = 64, VAL = 64;
  const m = Math.max(1, ...rs.map(r => Math.abs(r.excess))), plotW = W - LBL - VAL, x0 = LBL + plotW / 2, sc = (plotW / 2) / m;
  const bars = rs.map((r, i) => {
    const y = T + i * RH, w = Math.max(2, Math.abs(r.excess) * sc), x = r.excess >= 0 ? x0 : x0 - w, cls = pctCls(r.excess);
    return `<g class="sbar ${cls}" data-i="${i}" tabindex="0" role="button" aria-label="${esc(r.ticker)}: ${esc(pct(r.excess))} vs SPY">
      <rect class="hit" x="0" y="${y}" width="${W}" height="${RH}"/>
      <text class="tk" x="0" y="${y + RH / 2 + 5}">${esc(r.ticker)}</text>
      <rect class="bar" x="${x.toFixed(1)}" y="${y + 9}" width="${w.toFixed(1)}" height="${RH - 18}" rx="4"/>
      <text class="val" x="${W}" y="${y + RH / 2 + 5}" text-anchor="end">${esc(pct(r.excess))}</text></g>`;
  }).join("");
  return `<figure class="schart ent"><svg id="sc" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Each pick's return minus SPY's return since its flag date. The table below has every number.">
    <line class="zero" x1="${x0}" x2="${x0}" y1="${T - 4}" y2="${T + rs.length * RH + 4}"/>
    <text class="axl" x="${x0}" y="${H - 4}" text-anchor="middle">Even with SPY</text>${bars}</svg>
    <p class="readout" id="sread">Bar = pick return minus SPY return since the flag date. Tap a bar.</p></figure>`;
}
function bindScore() {
  const svg = $("#sc"), ro = $("#sread"); if (!svg || !ro) return;
  const rs = (INV().scorecard || []).filter(r => r.excess != null), idle = ro.innerHTML;
  const show = g => {
    const r = rs[+g.dataset.i]; if (!r) return;
    svg.querySelectorAll(".sbar").forEach(x => x.classList.toggle("dim", x !== g));
    ro.innerHTML = `<b>${esc(r.ticker)}</b> <span class="${pctCls(r.ret)}">${pct(r.ret)}</span>, SPY <span class="${pctCls(r.spy_ret)}">${pct(r.spy_ret)}</span> since ${esc(dateShort(r.flagged))}. <span class="${pctCls(r.excess)}">${pct(r.excess)}</span> vs SPY.`;
  };
  const hide = () => { svg.querySelectorAll(".sbar").forEach(x => x.classList.remove("dim")); ro.innerHTML = idle; };
  svg.querySelectorAll(".sbar").forEach(g => {
    g.addEventListener("pointerenter", () => show(g)); g.addEventListener("click", () => show(g));
    g.addEventListener("focus", () => show(g)); g.addEventListener("blur", hide);
  });
  svg.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") hide(); });
  if (moving()) track(G.fromTo(svg.querySelectorAll(".bar"), {autoAlpha: 0, scale: .97, transformOrigin: "50% 50%"},
    {autoAlpha: 1, scale: 1, duration: .35, stagger: .04, delay: .1, ease: "power2.out", clearProps: "transform,opacity,visibility"}));
}
function scorecard() {
  const rows = INV().scorecard || [];
  const head = `<h1 class="page-title ent">Scorecard</h1><p class="page-sub ent">Every flagged pick against SPY since the day it was flagged. Wins and losses alike.</p>`;
  if (!rows.length) return `${head}<div class="empty ent"><b>No picks scored yet.</b>A pick lands here the day a note flags it, priced against SPY from that day. The honest baseline is buying SPY and doing nothing.</div>${notAdvice}`;
  const ex = rows.filter(r => r.excess != null), ahead = ex.filter(r => r.excess > 0).length;
  const avg = ex.length ? ex.reduce((a, r) => a + r.excess, 0) / ex.length : null;
  const dds = new Set((INV().deepdives || []).map(d => d.id));
  const asOf = rows.map(r => r.current_date).filter(Boolean).sort().pop();
  return `${head}
    <ul class="ledger ent">
      <li><span class="k">Picks scored</span><span class="v num">${rows.length}</span></li>
      <li><span class="k">Ahead of SPY</span><span class="v"><span class="num">${ahead} of ${ex.length}</span></span></li>
      <li><span class="k">Average vs SPY</span><span class="v num ${pctCls(avg)}">${pct(avg)}</span></li>
    </ul>
    ${scoreChart(rows)}
    <div class="stable-wrap ent"><table class="stable">
      <caption class="sr">Each pick vs SPY since its flag date</caption>
      <thead><tr><th scope="col">Ticker</th><th scope="col" class="r">Return</th><th scope="col" class="r">SPY</th><th scope="col" class="r">vs SPY</th></tr></thead>
      <tbody>${rows.map(r => {
        const link = r.dd && dds.has(r.dd);
        return `<tr${link ? ` class="go" data-dd="${esc(r.dd)}"` : ""}>
          <th scope="row">${link ? `<a href="#dd/${encodeURIComponent(r.dd)}">${esc(r.ticker)}</a>` : esc(r.ticker)}<small>${esc(dateShort(r.flagged))}${r.verdict ? " · " + VERDICT[r.verdict][0] : ""}</small></th>
          <td class="r num"><span class="${pctCls(r.ret)}">${pct(r.ret)}</span><small>${price(r.flag_price)} → ${price(r.current_price)}</small></td>
          <td class="r num"><span class="${pctCls(r.spy_ret)}">${pct(r.spy_ret)}</span></td>
          <td class="r num"><b class="${pctCls(r.excess)}">${pct(r.excess)}</b></td></tr>`;
      }).join("")}</tbody></table></div>
    <p class="quiet ent">${asOf ? `Prices as of ${esc(dateLong(asOf))}. ` : ""}Returns are price only, from the flag-day close.</p>${notAdvice}`;
}

/* ---------- Watchlist: sources to read (not a feed, not signals) ---------- */
function wlList() {
  const W = INV().watchlist || {groups: []};
  const groups = W.groups.map(g => ({g, acc: g.accounts.filter(a => WL_FILTER === "all" || a.core)})).filter(x => x.acc.length);
  if (!groups.length) return `<div class="empty"><b>No sources listed.</b>The watchlist file is empty.</div>`;
  return groups.map(({g, acc}) => {
    const m = String(g.title || g.id).match(/^([^(]+)(?:\((.*)\))?/) || [];
    return `<section class="wgroup"><h2 class="day">${esc(plain((m[1] || g.id).trim()))}<span class="num">${acc.length}</span></h2>
      ${m[2] ? `<p class="wnote">${esc(plain(m[2]).replace(/^./, c => c.toUpperCase()))}.</p>` : ""}
      <ul class="wl">${acc.map(a => `<li><a href="https://x.com/${encodeURIComponent(a.handle)}" target="_blank" rel="noopener noreferrer">
        <span class="w-main"><span class="w-name">${esc(plain(a.name || a.handle))}${a.core ? `<span class="core">Daily</span>` : ""}</span>
        <span class="w-h">@${esc(a.handle)}</span>${a.why ? `<span class="w-why">${esc(plain(a.why))}</span>` : ""}</span>${OUT_ICO}</a></li>`).join("")}</ul></section>`;
  }).join("");
}
function watchlist() {
  const W = INV().watchlist || {groups: []}, n = W.n_accounts || 0, core = W.n_core || 0;
  return `<h1 class="page-title ent">Watchlist</h1>
    <p class="page-sub ent">${n} public accounts to read${W.verified_on ? `, checked ${esc(dateShort(W.verified_on))}` : ""}. <b>Daily</b> marks the ${core} read every weekday morning. Leads, not signals.</p>
    <div class="seg ent" role="group" aria-label="Show"><span class="thumb" aria-hidden="true"></span>
      <button type="button" data-f="all" aria-pressed="${WL_FILTER === "all"}">All ${n}</button><button type="button" data-f="core" aria-pressed="${WL_FILTER === "core"}">Daily scan ${core}</button></div>
    <div id="wlist">${wlList()}</div>`;
}
function placeThumb(animate) {
  const seg = $(".seg"); if (!seg) return;
  const btn = seg.querySelector(`[data-f="${WL_FILTER}"]`), th = seg.querySelector(".thumb");
  th.style.width = btn.offsetWidth + "px";
  if (animate && moving()) track(G.to(th, {x: btn.offsetLeft, duration: .34, ease: "power3.out"}));
  else if (G) G.set(th, {x: btn.offsetLeft}); else th.style.transform = `translateX(${btn.offsetLeft}px)`;
}
function bindWatch() {
  placeThumb(false);
  $$("[data-f]").forEach(b => b.onclick = () => {
    if (WL_FILTER === b.dataset.f) return;
    WL_FILTER = b.dataset.f;
    $$("[data-f]").forEach(x => x.setAttribute("aria-pressed", x.dataset.f === WL_FILTER));
    placeThumb(true);
    const list = $("#wlist");
    if (!moving()) { list.innerHTML = wlList(); return; }
    G.killTweensOf(list);
    track(G.to(list, {autoAlpha: 0, duration: .1, ease: "power1.in", onComplete: () => {
      list.innerHTML = wlList();
      track(G.fromTo(list, {autoAlpha: 0, scale: .97, transformOrigin: "50% 0%"}, {autoAlpha: 1, scale: 1, duration: .24, ease: "power2.out", clearProps: "transform,opacity,visibility"}));
    }}));
  });
}
window.addEventListener("resize", () => { if (CUR_TAB === "watchlist") placeThumb(false); });

/* ---------- ticker chips: link to the newest deep-dive, else the scorecard, else just a label ---------- */
const ddFor = t => (INV().deepdives || []).find(d => d.ticker === t) || null;   // list is newest first
function tickerChip(t) {
  const d = ddFor(t), onCard = !d && (INV().scorecard || []).some(r => r.ticker === t);
  if (d) return `<a class="chip" href="#dd/${encodeURIComponent(d.id)}" aria-label="${esc(t)}: open the deep-dive">${esc(t)}</a>`;
  if (onCard) return `<a class="chip" href="#scorecard" aria-label="${esc(t)}: open the scorecard">${esc(t)}</a>`;
  return `<span class="chip plain">${esc(t)}</span>`;
}
const NEWS = () => (DATA && DATA.news) || {days: []};
const PAPER = () => (DATA && DATA.paper) || {positions: [], equity: [], orders: []};
const INSIDER = () => (DATA && DATA.insider) || {days: []};

/* ---------- News: daily briefing, newest day and newest section first ---------- */
const BLOCKED_HOSTS = /(?:^|\.)(?:alpaca\.markets|robinhood\.com|interactivebrokers\.com|ibkr\.com|schwab\.com|fidelity\.com|etrade\.com|webull\.com|tradestation\.com|forex\.com)$/i;
function newsUrl(u) {
  try { const x = new URL(u); return (x.protocol === "https:" || x.protocol === "http:") && !BLOCKED_HOSTS.test(x.hostname) ? x.href : null; } catch (e) { return null; }
}
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return ""; } };

/* ---------- link previews: preview URLs live only in the decrypted payload (DATA.media); images load lazily from the
   source with no referrer. A failed image falls back to the source favicon, then to a monogram tile. ---------- */
const httpsOnly = u => typeof u === "string" && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : "";
const MEDIA = u => (DATA && DATA.media && u && (DATA.media[u] || null)) || null;
const mediaOf = (raw, url) => MEDIA(raw) || MEDIA(url) || {};
const monoOf = (name, url) => (String(name || hostOf(url) || "?").replace(/^(the|u\.s\.)\s+/i, "").match(/[A-Za-z0-9]/) || ["?"])[0].toUpperCase();
const PLAY = '<span class="play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M9 7.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L9.9 6.7a.6.6 0 0 0-.9.5Z" fill="currentColor"/></svg></span>';
function favTile(fav, mono, cls) {
  fav = httpsOnly(fav);
  return `<span class="thumb fav ${cls || ""}${fav ? "" : " mono"}" aria-hidden="true"><b>${esc(mono)}</b>${fav ? `<img src="${esc(fav)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ""}</span>`;
}
function thumbHTML(m, mono, cls) {
  const img = httpsOnly(m.img), fav = httpsOnly(m.fav);
  if (!img) return favTile(fav, mono, cls);
  return `<span class="thumb ${cls || ""}${m.kind === "video" ? " vid" : ""}" aria-hidden="true"><img src="${esc(img)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fav="${esc(fav)}" data-mono="${esc(mono)}" data-cls="${esc(cls || "")}">${m.kind === "video" ? PLAY : ""}</span>`;
}
function thumbFail(img) {
  const box = img.closest(".thumb"); if (!box) return;
  if (box.classList.contains("fav")) { img.remove(); box.classList.add("mono"); return; }
  const vid = box.classList.contains("vid");
  box.outerHTML = favTile(img.dataset.fav, img.dataset.mono || "?", (img.dataset.cls || "") + (vid ? " vid-fb" : ""));
}
document.addEventListener("error", e => { if (e.target instanceof HTMLImageElement && e.target.closest(".thumb")) thumbFail(e.target); }, true);
document.addEventListener("load", e => {                      // tracking pixels and 1px placeholders count as missing
  const t = e.target;
  if (t instanceof HTMLImageElement && t.closest(".thumb") && t.naturalWidth && t.naturalWidth < (t.closest(".fav") ? 8 : 48)) thumbFail(t);
}, true);
function newsItem(it, label) {
  const url = newsUrl(it.url), m = url ? mediaOf(it.url, url) : {}, src = it.source ? plain(it.source) : m.site || (url ? hostOf(url) : "");
  const vid = m.kind === "video" && httpsOnly(m.img), mono = monoOf(src, url);
  const head = url ? `<a class="nh stretch" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(plain(it.headline))}<span class="sr"> (opens in a new tab${vid ? ", video" : ""})</span></a>`
    : `<span class="nh">${esc(plain(it.headline))}</span>`;
  const meta = [src ? `<span class="news-src">${esc(src)}</span>` : "", label ? `<span>${esc(plain(label))}</span>` : ""].filter(Boolean).join('<span aria-hidden="true"> · </span>');
  return `<article class="news ent${url ? " card" : ""}${vid ? " video" : ""}">
    ${vid ? thumbHTML(m, mono, "t-wide") : ""}
    <div class="nc-row"><div class="nc-body"><h3>${head}</h3>${meta ? `<p class="nc-meta">${meta}</p>` : ""}</div>${url && !vid ? thumbHTML(m, mono, "t-sq") : ""}</div>
    ${it.why ? `<p class="news-why">${md(it.why)}</p>` : ""}
    ${(it.tickers || []).length ? `<div class="news-meta"><span class="chips">${it.tickers.map(tickerChip).join("")}</span></div>` : ""}
  </article>`;
}
function news() {
  const days = NEWS().days || [];
  const head = `<h1 class="page-title ent">News</h1><p class="page-sub ent">Financial, political and world news, briefed weekdays around 7 AM and noon Pacific.</p>`;
  if (!days.length) return `${head}<div class="empty ent"><b>No briefing yet.</b>The first one lands on a weekday morning.</div>${notAdvice}`;
  return head + days.map(d => `<h2 class="day ent">${esc(dayLabel(d.date, {weekday: "long"}))}<span>${d.n_items} item${d.n_items === 1 ? "" : "s"}</span></h2>
    ${d.sections.map(s => `${s.label ? `<p class="news-time ent">${esc(plain(s.label))}</p>` : ""}<div class="newslist">${s.items.map(it => newsItem(it, s.label)).join("")}</div>`).join("")}`).join("") + notAdvice;
}
/* a tappable source row (deep-dive sources): thumbnail or favicon, title, host, opens in a new tab */
function srcCard(u, raw, label) {
  const m = mediaOf(raw, u), host = hostOf(u), vid = m.kind === "video" && httpsOnly(m.img);
  const title = plain(label || m.title || "") || (/\.pdf($|\?)/i.test(u) ? "PDF document" : host);
  return `<li><a class="srow${vid ? " video" : ""}" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${thumbHTML(m, monoOf(m.site || host, u), vid ? "t-vid" : "t-sm")}
    <span class="sr-main"><span class="sr-t">${esc(title)}</span><span class="sr-h">${esc(m.site && m.site !== title ? m.site : host)}${vid ? " · Video" : ""}</span></span>${OUT_ICO}<span class="sr"> (opens in a new tab)</span></a></li>`;
}

/* ---------- Insider: public filings (House PTRs, Form 4 open-market buys, 13F highlights). Leads, not signals. ---------- */
const INS_SHORT = {congress: "Congress", form4: "Form 4", "13f": "13F"};
function insLinks(links) {
  return (links || []).map(l => {
    const u = safeUrl(l.url);
    return u ? `<a class="src pill" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${DOC_ICO}${esc(plain(l.label))}${OUT_ICO}<span class="sr"> (opens in a new tab)</span></a>`
      : `<span class="src-txt">${esc(plain(l.label))}</span>`;
  }).join("");
}
function insItem(it) {
  const tk = it.tickers || [], links = insLinks(it.links);
  const note = it.lag_note ? plain(it.lag_note).replace(/^\((.*)\)$/, "$1") : it.lag_inherited ? "for this quarter's filings" : "";
  const lag = it.lag ? `<p class="ins-lag"><span class="lbl">Filing lag</span><span class="lv">${esc(plain(it.lag))}</span>${note ? ` <span class="ln">${esc(note)}</span>` : ""}</p>` : "";
  return `<article class="ins ent">
    <div class="ins-top">${it.who ? `<h3>${esc(plain(it.who))}</h3>` : "<span></span>"}${it.unverified ? `<span class="unv">Unverified</span>` : ""}</div>
    ${it.text ? `<p class="ins-text">${md(it.text)}</p>` : ""}${lag}
    <div class="ins-meta"><span class="ins-src">${links || `<span class="src-txt">No source link</span>`}</span>${tk.length ? `<span class="chips">${tk.map(tickerChip).join("")}</span>` : ""}</div>
  </article>`;
}
function insNote(n) {
  const tk = n.tickers || [];
  return `<div class="ins-note ent">${n.unverified ? `<span class="unv">Unverified</span>` : ""}<p>${md(n.text)}</p>${tk.length ? `<span class="chips">${tk.map(tickerChip).join("")}</span>` : ""}</div>`;
}
function insider() {
  const days = INSIDER().days || [], d0 = days[0];
  const head = `<h1 class="page-title ent">Insider</h1><p class="page-sub ent">${d0 && d0.intro ? md(d0.intro) : "Public filings from members of Congress, company insiders and large funds. Leads, not signals."}</p>`;
  if (!days.length) return `${head}<div class="empty ent"><b>No insider briefing yet.</b>House trade reports, Form 4 open-market buys and 13F highlights land here when a dated note is written.</div>${notAdvice}`;
  const cav = c => `<aside class="caveat ent" aria-label="Caveats"><span class="lbl">Caveats</span><p>${md(c)}</p></aside>`;
  const jump = d0.sections.length > 1 ? `<div class="jump ent" role="group" aria-label="Jump to a section">${d0.sections.map((s, i) =>
    `<button type="button" data-jump="ins-0-${i}">${esc(INS_SHORT[s.key] || plain(s.label))}<span class="num">${s.items.length}</span></button>`).join("")}</div>` : "";
  return head + (d0.caveats ? cav(d0.caveats) : "") + jump + days.map((d, di) => `<h2 class="day ent">${esc(dayLabel(d.date, {weekday: "long"}))}<span>${d.n_items} filing${d.n_items === 1 ? "" : "s"}</span></h2>
    ${di > 0 && d.caveats && d.caveats !== d0.caveats ? cav(d.caveats) : ""}
    ${d.sections.map((s, i) => `<section class="ins-sec" id="ins-${di}-${i}" aria-labelledby="ins-h-${di}-${i}">
      <h2 class="sec ent" id="ins-h-${di}-${i}">${esc(plain(s.label))}</h2>
      ${s.scope ? `<p class="ins-scope ent">${esc(plain(s.scope))}</p>` : ""}
      ${s.intro ? `<p class="ins-intro ent">${md(s.intro)}</p>` : ""}
      <div class="inslist">${s.items.map(insItem).join("")}${(s.notes || []).map(insNote).join("")}</div>
    </section>`).join("")}`).join("") + notAdvice;
}
function bindInsider() {
  $$("[data-jump]").forEach(b => b.onclick = () => {
    const el = document.getElementById(b.dataset.jump); if (!el) return;
    el.scrollIntoView({behavior: moving() ? "smooth" : "auto", block: "start"});
  });
}

/* ---------- Portfolio: read-only paper book (equity vs SPY, positions, order log) ---------- */
const qtyFmt = q => q == null ? "" : Number(q).toLocaleString("en-US", {maximumFractionDigits: 4});
const PAPER_BADGE = `<span class="paper-badge">Paper</span>`;
function eqSeries() {
  const eq = PAPER().equity || [];
  if (eq.length < 2 || !eq[0].b) return null;
  const b0 = eq[0].b, s0i = eq.findIndex(p => p.s), s0 = s0i >= 0 ? eq[s0i].s : null;
  return eq.map(p => ({d: p.d, eq: p.b, b: (p.b / b0 - 1) * 100, s: s0 && p.s ? (p.s / s0 - 1) * 100 : null}));
}
function eqChart(pts) {
  if (!pts) return `<div class="chart-empty ent">The equity line starts after the first two daily exports.</div>`;
  const hasS = pts.some(p => p.s != null);
  const W = Math.round(chartWidth()) - 8, H = 180, T = 10, B = 22, R = 44;
  const vals = pts.flatMap(p => p.s != null ? [p.b, p.s] : [p.b]);
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const pad = (hi - lo) * .12 || 1; lo -= pad; hi += pad;
  const pw = W - R, x = i => i * pw / (pts.length - 1), y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const path = k => { let d = "", pen = false; pts.forEach((p, i) => { if (p[k] == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`; pen = true; }); return d; };
  const step = (hi - lo) / 3, ticks = [0];
  [-1, 1].forEach(sg => { const t = sg * Math.max(Math.abs(lo), Math.abs(hi)) * .7; if (Math.abs(t) > step * .6 && t > lo && t < hi) ticks.push(Math.round(t * 10) / 10); });
  const last = pts[pts.length - 1];
  return `<figure class="echart ent">
    <div class="legend" aria-hidden="true"><span><i class="lg book"></i>Paper book <b class="num">${pct(last.b)}</b></span>${hasS ? `<span><i class="lg spy"></i>SPY <b class="num">${last.s != null ? pct(last.s) : "—"}</b></span>` : ""}</div>
    <svg id="eqc" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Paper book ${esc(pct(last.b))}${hasS && last.s != null ? `, SPY ${esc(pct(last.s))}` : ""} since ${esc(dateLong(pts[0].d))}. The figures are in the ledger above.">
      ${ticks.map(t => `<line class="${t === 0 ? "zero" : "grid"}" x1="0" x2="${pw}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/><text class="axl" x="${W}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${esc(pct(t))}</text>`).join("")}
      <text class="axl" x="0" y="${H - 4}">${esc(dateShort(pts[0].d))}</text><text class="axl" x="${pw}" y="${H - 4}" text-anchor="end">${esc(dateShort(last.d))}</text>
      ${hasS ? `<path class="ln spy" d="${path("s")}"/>` : ""}<path class="ln book" d="${path("b")}"/>
      <line class="xh" id="eqx" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
      <circle class="dot book" id="eqdb" r="4" cx="0" cy="0" visibility="hidden"/>${hasS ? `<circle class="dot spy" id="eqds" r="4" cx="0" cy="0" visibility="hidden"/>` : ""}
      <rect class="hit" id="eqh" x="0" y="0" width="${pw}" height="${H}"/></svg>
    <p class="readout" id="eqr">Change since ${esc(dateLong(pts[0].d))}${hasS ? "" : ". No SPY series in the export yet"}. Touch the chart for a day.</p></figure>`;
}
function bindPort() {
  const svg = $("#eqc"), hit = $("#eqh"), ro = $("#eqr"), pts = eqSeries();
  if (!svg || !hit || !pts) return;
  const idle = ro.innerHTML, vb = svg.viewBox.baseVal, pw = +hit.getAttribute("width");
  // dot positions use the same scale the paths were drawn with
  const vals = pts.flatMap(p => p.s != null ? [p.b, p.s] : [p.b]);
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals); const pad = (hi - lo) * .12 || 1; lo -= pad; hi += pad;
  const T = 10, B = 22, H = vb.height, y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const show = ev => {
    const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) * vb.width / r.width;
    const i = Math.max(0, Math.min(pts.length - 1, Math.round(px / pw * (pts.length - 1)))), p = pts[i], X = (i * pw / (pts.length - 1)).toFixed(1);
    const xh = $("#eqx"), db = $("#eqdb"), ds = $("#eqds");
    xh.setAttribute("x1", X); xh.setAttribute("x2", X); xh.setAttribute("visibility", "visible");
    db.setAttribute("cx", X); db.setAttribute("cy", y(p.b).toFixed(1)); db.setAttribute("visibility", "visible");
    if (ds) { if (p.s != null) { ds.setAttribute("cx", X); ds.setAttribute("cy", y(p.s).toFixed(1)); ds.setAttribute("visibility", "visible"); } else ds.setAttribute("visibility", "hidden"); }
    ro.innerHTML = `<b>${esc(dateLong(p.d))}</b> Book <span class="num">${money(p.eq)}</span> (${pct(p.b)})${p.s != null ? `, SPY ${pct(p.s)}` : ""}`;
  };
  const hide = () => { ["#eqx", "#eqdb", "#eqds"].forEach(s => { const el = $(s); if (el) el.setAttribute("visibility", "hidden"); }); ro.innerHTML = idle; };
  hit.addEventListener("pointermove", show); hit.addEventListener("pointerdown", show);
  hit.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") hide(); });
}
function portfolio() {
  const P = PAPER(), pos = P.positions || [], ord = P.orders || [], pts = eqSeries();
  const head = `<h1 class="page-title ent">Portfolio ${PAPER_BADGE}</h1>
    <p class="page-sub ent">A paper book that tests the desk's notes against SPY${P.haircut_bps != null ? `, after a ${esc(String(P.haircut_bps))} bp cost haircut` : ""}. No real money.</p>`;
  if (!pos.length && !ord.length && !pts) return `${head}<div class="chart-empty ent">No paper positions yet. The book updates weekdays around 1:30 PM Pacific.</div>${notAdvice}`;
  const last = pts ? pts[pts.length - 1] : null, upl = pos.reduce((a, p) => a + (p.pl || 0), 0), hasPl = pos.some(p => p.pl != null);
  const vsSpy = last && last.s != null ? last.b - last.s : null;
  const ledger = `<ul class="ledger ent">
    <li><span class="k">Book value</span><span class="v num">${last ? money(last.eq) : "—"}</span></li>
    <li><span class="k">Since ${pts ? esc(dateShort(pts[0].d)) : "start"}</span><span class="v num ${last ? pctCls(last.b) : ""}">${last ? pct(last.b) : "—"}</span></li>
    <li><span class="k">vs SPY, same days</span><span class="v num ${vsSpy != null ? pctCls(vsSpy) : ""}">${vsSpy != null ? pct(vsSpy).replace("%", " pts") : "—"}</span></li>
    <li><span class="k">Open positions</span><span class="v num">${pos.length}</span></li>
    ${hasPl ? `<li><span class="k">Unrealized P&amp;L</span><span class="v num ${signCls(upl)}">${money(upl, true)}</span></li>` : ""}
  </ul>`;
  const posT = pos.length ? `<div class="stable-wrap ent"><table class="stable ptable">
      <caption class="sr">Open paper positions</caption>
      <thead><tr><th scope="col">Ticker</th><th scope="col" class="r">Value</th><th scope="col" class="r">P&amp;L</th></tr></thead>
      <tbody>${pos.map(p => {
        const d = ddFor(p.ticker);
        const meta = [p.qty != null ? qtyFmt(p.qty) + " sh" : "", p.avg != null ? "avg " + price(p.avg) : ""].filter(Boolean).join(" · ");
        return `<tr><th scope="row">${d ? `<a href="#dd/${encodeURIComponent(d.id)}">${esc(p.ticker)}</a>` : esc(p.ticker)}<small>${esc(meta)}</small></th>
          <td class="r num">${p.value != null ? money(p.value) : "—"}<small>${p.last != null ? "last " + price(p.last) : ""}</small></td>
          <td class="r num">${p.pl != null ? `<b class="${signCls(p.pl)}">${money(p.pl, true)}</b>` : "—"}<small>${p.plpc != null ? pct(p.plpc) : ""}</small></td></tr>`;
      }).join("")}</tbody></table></div>` : `<p class="quiet ent">No open positions.</p>`;
  const SIDE = {buy: "Buy", sell: "Sell"};
  const ordL = ord.length ? `<ul class="ledger olog ent">${ord.map(o => {
      const what = [o.side ? SIDE[o.side] : "", o.qty != null ? qtyFmt(o.qty) + " sh" : o.notional != null ? money(o.notional) : "", o.type || ""].filter(Boolean).join(" · ");
      const st = o.status ? o.status[0].toUpperCase() + o.status.slice(1) : "";
      return `<li><span class="k"><b>${esc(o.ticker)}</b> <span class="o-what">${esc(what)}</span>
          <small>${o.t ? esc(o.t.length > 10 ? `${dayLabel(deskDay(o.t))}, ${timeOf(o.t)}` : dateLong(o.t)) : ""}${o.note ? " · " + esc(plain(o.note)) : ""}</small></span>
        <span class="v num">${o.price != null ? price(o.price) : ""}<small class="o-st${o.status && o.status !== "filled" ? " muted" : ""}">${esc(st)}</small></span></li>`;
    }).join("")}</ul>` : `<p class="quiet ent">No paper orders yet.</p>`;
  return `${head}${ledger}
    <h2 class="sec ent">Book vs SPY</h2>${eqChart(pts)}
    ${pts && !P.equity_net ? `<p class="quiet ent">The export has no after-cost column, so this line is before the haircut.</p>` : ""}
    <h2 class="sec ent">Positions</h2>${posT}
    <h2 class="sec ent">Order log</h2>${ordL}
    <p class="quiet ent">${P.as_of ? `Exported ${esc(P.as_of.length > 10 ? `${dateLong(deskDay(P.as_of))}, ${timeOf(P.as_of)}` : dateLong(P.as_of))}. ` : ""}Paper fills skip dividends, slippage and fees, so treat the gap to SPY as a rough read.</p>${notAdvice}`;
}

/* ---------- entrance: once per unlock, then action-driven motion only ---------- */
function entrance() {
  if (!moving()) return;
  const els = $$("#view .ent").slice(0, 14);
  if (els.length) track(G.fromTo(els, {autoAlpha: 0, scale: .97, transformOrigin: "50% 0%"},
    {autoAlpha: 1, scale: 1, duration: .42, stagger: .045, ease: "power2.out", clearProps: "transform,opacity,visibility"}));
}

/* ---------- lab archive (reached from Settings, not a tab: batch screens, badges, shelf, arena) ---------- */
const fmtN = n => (Number(n) || 0).toLocaleString("en-US");
const runName = id => String(id || "").replace(/^BATCH_SCREEN_/, "Batch screen ").replace(/_/g, " ");
const RUN_STATE = {finished: "Finished", running: "Running", stale: "No update for a while", idle: "Idle", locked: "Locked, not run yet"};
function xpBar(r) {
  const p = r.total ? Math.min(1, r.done / r.total) : 0;
  return `<div class="xp" role="progressbar" aria-label="${esc(runName(r.id))} progress" aria-valuemin="0" aria-valuemax="${r.total}" aria-valuenow="${r.done}">
    <span class="xp-fill" data-p="${p}" style="transform:scaleX(${p})"></span></div>
    <div class="xp-lbl"><span class="num">${fmtN(r.done)} / ${fmtN(r.total)}</span><span>${r.updated ? (r.status === "locked" ? "Locked " : "Updated ") + esc(ago(r.updated)) : ""}</span></div>`;
}
function runCard(r, i) {
  const st = RUN_STATE[r.status] || esc(r.status);
  const stats = r.passed_first_screen == null ? "" : `<ul class="ledger lab-ledger">
    <li><span class="k">Passed the first screen</span><span class="v">${fmtN(r.passed_first_screen)}</span></li>
    <li><span class="k">Survived every test</span><span class="v">${fmtN(r.survivors)}</span></li></ul>`;
  const grid = r.grid && r.grid.length ? `<canvas class="kgrid" data-run="${i}" role="img" aria-label="${fmtN(r.total)} variants, ${fmtN(r.passed_first_screen)} passed the first screen"></canvas>
    <div class="klegend"><span><i class="sw out"></i>Knocked out</span><span><i class="sw in"></i>Passed first screen</span></div>
    <ul class="fams">${r.grid.map(g => `<li><span>${esc(plain(g.family))}</span><span class="num">${fmtN(g.pass)} of ${fmtN(g.n)}</span></li>`).join("")}</ul>` : "";
  return `<article class="run lab-sec"><div class="run-head"><b>${esc(runName(r.id))}</b><span class="state ${r.status === "finished" || r.status === "running" ? "running" : "building"}">${st}</span></div>
    ${xpBar(r)}${stats}${grid}</article>`;
}
function arenaChart(eq) {
  if (!eq || eq.length < 2) return "";
  const W = Math.round(chartWidth()) - 34, H = 120, T = 10, B = 14, vs = eq.map(p => p.v);
  const lo0 = Math.min(0, ...vs), hi0 = Math.max(0, ...vs), pad = (hi0 - lo0) * .15 || 1, lo = lo0 - pad, hi = hi0 + pad;
  const x = i => i * W / (eq.length - 1), y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const d = eq.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  return `<svg class="arena-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Running total in R after each closed trade, now ${fmtR(vs[vs.length - 1])}">
    <line class="base" x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"/><path class="line ${signCls(vs[vs.length - 1])}" d="${d}"/></svg>`;
}
function arena(a) {
  if (!a) return `<div class="empty"><b>No lab bot running.</b>A new one starts when an idea passes the screen.</div>`;
  const ts = a.test_score;
  const rows = a.trades.length ? `<div class="rows">${a.trades.map(t => `<div class="row k-${t.R > 0 ? "win" : "loss"}">${glyph(t.R > 0 ? "win" : "loss")}
    <div class="body"><div class="ttl">${esc(t.pair)} ${t.R > 0 ? "won" : "lost"}</div><div class="meta">${esc(dayKey(t.t))}, ${esc(timeOf(t.t))}</div></div>
    <div class="amt ${signCls(t.R)}">${fmtR(t.R)}</div></div>`).join("")}</div>` : "";
  return `<article class="arena lab-sec"><div class="run-head"><div><b>${esc(plain(a.name))}</b><div class="code">${esc(a.bot)}</div></div>
      <span class="state ${esc(a.status)}">${a.status === "running" ? "Running" : "Retired"}</span></div>
    <div class="recs"><div class="rec"><b>${a.n_trades}</b><span>Trades</span></div><div class="rec"><b>${a.wins}${MINUS}${a.n_trades - a.wins}</b><span>Won, lost</span></div>
      <div class="rec"><b>${fmtR(a.totalR)}</b><span class="term" data-t="r">Total R</span></div><div class="rec"><b>${a.open}</b><span>Open</span></div></div>
    ${a.n_trades ? arenaChart(a.equity) : `<div class="chart-empty">0 trades yet. The line starts after its first trade closes.</div>`}
    ${ts ? `<p class="note">Screen result: ${ts.trades} past trades, ${ts.win_rate}% won, ${fmtR(ts.avgR)} per trade.</p>` : ""}
    ${a.last ? `<p class="note">Last check-in ${esc(ago(a.last))}.</p>` : ""}${rows}</article>`;
}
function lab() {
  const L = DATA.lab;
  const back = "";
  if (!L) return `${back}<h1 class="page-title">Lab</h1><div class="empty"><b>Nothing to show yet.</b>Lab numbers arrive with the next desk update.</div>`;
  const pg = L.progress || {}, recent = pg.recent || [];
  const freshTxt = pg.present ? (pg.stale ? "Live progress hasn't updated for a while" : pg.updated_at ? "Live progress updated " + ago(pg.updated_at) : "") : "";
  return `${back}<h1 class="page-title">Lab</h1><p class="page-sub">Archive of the paused forex research lab. Every idea it tried, and what was left standing.</p>
  <section class="tally lab-sec"><span class="tally-n num" id="ntr" data-n="${L.n_trials || 0}">${fmtN(L.n_trials)}</span><span class="tally-k">Total attempts, counting every version tested</span></section>
  <ul class="lbadges lab-sec" aria-label="Levels">${L.badges.map(b => `<li class="lb ${b.earned ? "on" : ""}"><b class="num">${fmtN(b.n)}</b><span>${esc(b.label)}</span><small>${esc(plain(b.note))}</small></li>`).join("")}</ul>
  <h2 class="sec">Batch runs</h2>${freshTxt ? `<p class="lab-fresh">${esc(freshTxt)}.</p>` : ""}
  ${L.runs.length ? L.runs.map(runCard).join("") : `<div class="empty"><b>No batch runs yet.</b></div>`}
  ${recent.length ? `<h2 class="sec">Just tested</h2><ul class="recent lab-sec">${recent.slice().reverse().map(x => `<li class="${x.verdict}"><span>${esc(plain(x.label))}</span><span>${x.verdict === "pass" ? "Passed" : "Out"}</span></li>`).join("")}</ul>` : ""}
  <h2 class="sec">Survivor shelf</h2>
  ${L.shelf.length ? `<ul class="shelf lab-sec">${L.shelf.map(s => `<li><b>${esc(plain(s.label))}</b><span>${esc(runName(s.run))}${s.trades != null ? `, ${s.trades} trades` : ""}${s.avgR != null ? `, ${fmtR(s.avgR)} per trade` : ""}</span></li>`).join("")}</ul>`
    : `<div class="shelf-empty lab-sec"><b>No survivors yet.</b>An idea lands here only after it passes every test, including the luck check.</div>`}
  <h2 class="sec">Arena</h2><p class="lab-fresh">The lab bot on the demo account, with tiny bets.</p>
  ${arena(L.arena)}`;
}
function drawGrid(cv, run, prog) {
  const css = getComputedStyle(document.documentElement);
  const cOut = css.getPropertyValue("--cell-out").trim() || "#ccc", cIn = css.getPropertyValue("--signal").trim() || "#1a56db";
  const cAlive = css.getPropertyValue("--cell-alive").trim() || "#888";
  const pcs = getComputedStyle(cv.parentElement), W = Math.floor(cv.parentElement.clientWidth - parseFloat(pcs.paddingLeft) - parseFloat(pcs.paddingRight)), S = 4, GAP = 1, P = S + GAP, cols = Math.max(20, Math.floor((W + GAP) / P)), FG = 4;
  let rows = 0; run.grid.forEach(g => rows += Math.ceil(g.n / cols));
  const H = rows * P + (run.grid.length - 1) * FG, dpr = Math.min(2, window.devicePixelRatio || 1);
  if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + "px"; cv.style.height = H + "px"; }
  const ctx = cv.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  let y0 = 0, k = 0;
  run.grid.forEach(g => {
    for (let i = 0; i < g.n; i++, k++) {
      const pass = g.bits[i] === "1", gone = !pass && ((k * 2654435761) % 1000) / 1000 < prog;   // hashed order: knockouts scatter
      ctx.fillStyle = pass ? (prog >= 1 ? cIn : cAlive) : gone ? cOut : cAlive;
      ctx.fillRect((i % cols) * P, y0 + Math.floor(i / cols) * P, S, S);
    }
    y0 += Math.ceil(g.n / cols) * P + FG;
  });
}
function bindLab() {
  const L = DATA.lab; if (!L) return;
  const cvs = $$(".kgrid");
  cvs.forEach(cv => {
    const run = L.runs[+cv.dataset.run];
    if (!moving()) { drawGrid(cv, run, 1); return; }
    drawGrid(cv, run, 0);
    const o = {p: 0};
    track(G.to(o, {p: 1, duration: 1.6, delay: .35, ease: "power1.inOut", onUpdate: () => drawGrid(cv, run, o.p), onComplete: () => drawGrid(cv, run, 1)}));
  });
  const n = $("#ntr");
  if (moving()) {
    const secs = $$(".lab-sec");
    if (secs.length) track(G.fromTo(secs, {autoAlpha: 0, scale: .97}, {autoAlpha: 1, scale: 1, duration: .4, stagger: .05, ease: "power2.out", clearProps: "transform,opacity,visibility"}));
    $$(".xp-fill").forEach(f => track(G.fromTo(f, {scaleX: 0}, {scaleX: +f.dataset.p, duration: .8, delay: .15, ease: "power2.out"})));
    if (n) { const v = +n.dataset.n, o = {v: Math.round(v * .9)}; track(G.to(o, {v, duration: .9, ease: "power2.out", onUpdate: () => n.textContent = fmtN(Math.round(o.v)), onComplete: () => n.textContent = fmtN(v)})); }
  }
}
window.addEventListener("resize", () => { if (CUR_TAB === "lab" && DATA && DATA.lab) $$(".kgrid").forEach(cv => { cv.width = 0; drawGrid(cv, DATA.lab.runs[+cv.dataset.run], 1); }); });

/* ---------- skeleton (shown while the saved key decrypts the desk) ---------- */
function skeleton() {
  const row = `<div class="sk-row"><span class="sk sk-line"></span><span class="sk sk-line s"></span></div>`;
  return `<div class="sk-wrap" aria-busy="true" aria-label="Loading the desk">
    <span class="sk sk-title"></span><span class="sk sk-sub"></span>
    <div style="margin-top:28px">${row}${row}${row}${row}</div></div>`;
}
let BOOTING = false;

/* ---------- lock ---------- */
function lockScreen() {
  if (!ENVELOPE) return `<div class="lockwrap"><div class="lockico">${LOCK}</div>
    <h1>Can't reach the desk</h1><p>No connection, and no saved copy on this device yet. Connect to the internet and try again.</p>
    <button class="btn" id="retry" type="button">Try again</button></div>`;
  return `<div class="lockwrap"><div class="lockico">${LOCK}</div>
    <h1>Locked</h1><p>Enter your passcode.</p>
    <label class="sr" for="code">Passcode</label>
    <input id="code" class="field" type="text" inputmode="text" autocapitalize="none" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Passcode" enterkeyhint="go">
    <p id="lockerr" class="err" role="alert"></p>
    <button class="btn" id="unlock" type="button">Unlock</button>
    <p class="fine">Stays unlocked on this device until you lock it.</p></div>`;
}
function bindLock() {
  const retry = $("#retry"); if (retry) { retry.onclick = () => { retry.disabled = true; retry.textContent = "Trying"; load(); }; return; }
  const go = async () => {
    const btn = $("#unlock"), err = $("#lockerr"), code = $("#code");
    if (!code.value.trim()) { err.textContent = "Type the passcode first."; return; }
    btn.disabled = true; btn.textContent = "Unlocking…"; err.textContent = ""; code.classList.remove("bad");
    try { await tryUnlock(code.value); }
    catch (e) {
      err.textContent = "That passcode didn't work. Check the spelling and try again.";
      btn.disabled = false; btn.textContent = "Unlock";
      code.classList.add("bad"); code.setAttribute("aria-invalid", "true");
      if (moving()) G.fromTo(code, {x: 0}, {keyframes: {x: [0, -10, 10, -6, 6, -3, 0]}, duration: .36, ease: "none", clearProps: "transform"});
      code.select();
    }
  };
  $("#unlock").onclick = go;
  $("#code").onkeydown = e => { if (e.key === "Enter") go(); };
  $("#code").oninput = e => { e.target.classList.remove("bad"); e.target.removeAttribute("aria-invalid"); };
  setTimeout(() => { const c = $("#code"); if (c) c.focus(); }, 250);
}

/* ---------- routing, render + transitions ---------- */
function route(h) {
  let r = decodeURIComponent((h || location.hash || "#today").slice(1));
  if (OLD_ROUTES[r]) r = OLD_ROUTES[r];
  if (r.startsWith("dd/")) return {tab: "dd", id: r.slice(3), nav: "deepdives"};
  if (r === "lab") return {tab: "lab", nav: null};
  return TABS.includes(r) ? {tab: r, nav: r} : {tab: "today", nav: "today"};
}
/* ---------- reader back control: pinned in the top bar on every detail / reader view ---------- */
const READERS = {dd: {href: "#deepdives", label: "Deep-dives"}, lab: {href: "#today", label: "Today"}};
const TAB_LABEL = {today: "Today", news: "News", insider: "Insider", portfolio: "Portfolio", deepdives: "Deep-dives", scorecard: "Scorecard", watchlist: "Watchlist"};
let NAV_STACK = [], SCROLLS = {};
const curHash = () => location.hash || "#today";
const prevTabHash = () => {                                    // the list we came from, if it is a tab
  const p = NAV_STACK.length > 1 ? NAV_STACK[NAV_STACK.length - 2] : null;
  return p && TABS.includes(route(p).nav) ? p : null;
};
function setBack(rt) {
  const r = READERS[rt.tab], b = $("#topback"), on = !!(r && UNLOCKED);
  document.body.classList.toggle("reading", on);
  if (!b) return;
  b.hidden = !on;
  if (!on) return;
  const p = prevTabHash(), lbl = p ? TAB_LABEL[route(p).nav] : r.label;
  b.setAttribute("href", p || r.href);
  b.querySelector(".tb-l").textContent = lbl;
  b.setAttribute("aria-label", "Back to " + lbl);
}
function goBack(e) {
  if (e) e.preventDefault();
  if (prevTabHash()) history.back();                           // same path as edge-swipe and the browser back button
  else location.hash = $("#topback").getAttribute("href") || "#today";
}
function render(opts = {}) {
  const view = $("#view"), rt = route();
  setBack(rt);
  document.body.classList.toggle("locked", !UNLOCKED);
  setTitle(rt);
  if (!UNLOCKED && MENU_OPEN) closeMenu({instant: true, focus: false});
  const paint = () => {
    killView();
    if (!UNLOCKED || !DATA) { view.innerHTML = lockScreen(); bindLock(); CUR_TAB = null; return; }
    view.innerHTML = rt.tab === "dd" ? reader(rt.id) : ({today, news, insider, portfolio, deepdives, scorecard, watchlist, lab}[rt.tab])();
    CUR_TAB = rt.tab;
    if (rt.tab === "scorecard") bindScore();
    if (rt.tab === "portfolio") bindPort();
    if (rt.tab === "watchlist") bindWatch();
    if (rt.tab === "insider") bindInsider();
    if (rt.tab === "today") bindToday();
    if (rt.tab === "lab") bindLab();
    $$("tr.go").forEach(tr => tr.onclick = e => { if (!e.target.closest("a")) location.hash = "#dd/" + encodeURIComponent(tr.dataset.dd); });
    if (ENTRANCE && rt.tab !== "lab") { ENTRANCE = false; entrance(); }
    if (opts.scroll != null) scrollTo(0, opts.scroll);
  };
  if (!moving() || !view.childElementCount || !(opts.dir || opts.fade)) { paint(); return; }
  G.killTweensOf(view);
  const dx = opts.dir ? 14 * Math.sign(opts.dir) : 0, dy = opts.fade ? 8 : 0;
  G.to(view, {autoAlpha: 0, x: -dx, y: -dy / 2, duration: .14, ease: "power1.in", onComplete: () => {
    paint();
    const skipIn = opts.fade && UNLOCKED && VIEW_TWEENS.length && CUR_TAB !== "lab" && CUR_TAB !== "scorecard"; // entrance handles it
    if (skipIn) G.set(view, {autoAlpha: 1, x: 0, y: 0, clearProps: "transform,opacity,visibility"});
    else G.fromTo(view, {autoAlpha: 0, x: dx, y: dy}, {autoAlpha: 1, x: 0, y: 0, duration: .3, ease: "power3.out", clearProps: "transform,opacity,visibility"});
  }});
}

/* ---------- top bar title: the open screen's name (the wordmark only while locked) ---------- */
function titleFor(rt) {
  if (!UNLOCKED) return "Desk Buddy";
  if (rt.tab === "dd") { const d = (INV().deepdives || []).find(x => x.id === rt.id); return d ? d.ticker : "Deep-dive"; }
  return rt.tab === "lab" ? "Lab" : TAB_LABEL[rt.tab] || "Desk Buddy";
}
function setTitle(rt) {
  const el = $("#toptitle"), t = titleFor(rt);
  if (!el || el.textContent === t) return;
  el.textContent = t;
  if (moving()) { G.killTweensOf(el); G.fromTo(el, {autoAlpha: 0, x: -4}, {autoAlpha: 1, x: 0, duration: .26, ease: "power2.out", clearProps: "transform,opacity,visibility"}); }
}

/* ---------- section menu: a left drawer with a live preview per screen ----------
   Spring open (transform/opacity only), modest row stagger, blurred backdrop. Closes on outside tap, Escape, the close
   button, a left swipe, or any navigation. Rows are a keyboard list (arrows, Home/End, Enter); focus is trapped while open
   and returns to the menu button. Reduced motion: instant open and close, no stagger, no spring. */
const NAV_ICO = {
  today: '<path d="M5 6.5h14M5 12h14M5 17.5h9"/>',
  news: '<path d="M5 5.5h11v12.5a1.5 1.5 0 0 0 1.5 1.5H6.5A1.5 1.5 0 0 1 5 18V5.5ZM16 9h3v9a1.5 1.5 0 0 1-3 0M8 9h5M8 12.5h5M8 16h3"/>',
  insider: '<path d="M4 9.5 12 5l8 4.5M6 10.5v6.5M10 10.5v6.5M14 10.5v6.5M18 10.5v6.5M4 19.5h16"/>',
  portfolio: '<path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5H12V3.5ZM15 3.9A8.5 8.5 0 0 1 20.1 9H15V3.9Z"/>',
  deepdives: '<path d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1-1.5ZM14 3.5V8h4M9 12.5h6M9 16h4"/>',
  scorecard: '<path d="M4 20h16M7 16v-5M12 16V6M17 16v-8"/>',
  watchlist: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0M15.5 6.2a3 3 0 0 1 0 5.6M17.5 14.2A5 5 0 0 1 20.5 19"/>',
  lab: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3"/>',
  settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2.2"/><circle cx="8" cy="17" r="2.2"/>',
};
const navIco = k => `<span class="nm-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${NAV_ICO[k]}</svg></span>`;
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
function preview(k) {                                          // {meta, line, thumb}; calm copy when empty
  const I = INV();
  if (k === "today") {
    const d = (I.leads || [])[0], it = d && d.items[0], top = (SIGNALS().rows || [])[0];
    if (!d) return {line: top ? `Top of the ranking: ${top.ticker}` : "No leads yet.", meta: ""};
    return {meta: `${plural(d.n_items || d.items.length, "lead")} · ${dayLabel(d.date)}`,
      line: it ? `${plain(it.topic)}${it.what ? ": " + plain(it.what) : ""}` : "Nothing worth noting."};
  }
  if (k === "news") {
    const d = (NEWS().days || [])[0];
    if (!d) return {line: "No briefing yet.", meta: ""};
    const items = d.sections.flatMap(s => s.items), first = items[0];
    const withImg = items.find(it => { const u = newsUrl(it.url); return u && httpsOnly(mediaOf(it.url, u).img); });
    const m = withImg ? mediaOf(withImg.url, newsUrl(withImg.url)) : null;
    return {meta: `${plural(d.n_items, "item")} · ${dayLabel(d.date)}`, line: first ? plain(first.headline) : "",
      thumb: m ? thumbHTML(m, monoOf(withImg.source, withImg.url), "t-nm") : ""};
  }
  if (k === "insider") {
    const d = (INSIDER().days || [])[0];
    if (!d) return {line: "No insider briefing yet.", meta: ""};
    const it = d.sections.flatMap(s => s.items)[0];
    return {meta: `${plural(d.n_items, "filing")} · ${dayLabel(d.date)}`,
      line: it ? [plain(it.who || ""), (it.tickers || []).slice(0, 3).join(", ")].filter(Boolean).join(" · ") : "Notes only."};
  }
  if (k === "portfolio") {
    const P = PAPER(), pos = P.positions || [], pts = eqSeries(), last = pts && pts[pts.length - 1];
    if (!pos.length && !pts) return {line: "No paper positions yet.", meta: "Paper"};
    return {meta: `${plural(pos.length, "position")} · Paper`,
      line: last ? `Book ${pct(last.b)}${last.s != null ? `, SPY ${pct(last.s)}` : ""} since ${dateShort(pts[0].d)}` : pos.slice(0, 4).map(p => p.ticker).join(", ")};
  }
  if (k === "deepdives") {
    const l = I.deepdives || [], d = l[0], q = (I.queue || []).length;
    if (!d) return {line: "No notes yet.", meta: q ? `${q} waiting` : ""};
    return {meta: plural(l.length, "note"), line: `${d.ticker}${d.company ? " · " + plain(d.company) : ""}${d.verdict ? " · " + VERDICT[d.verdict][0] : ""}`};
  }
  if (k === "scorecard") {
    const sc = I.scorecard || [], ex = sc.filter(r => r.excess != null);
    if (!sc.length) return {line: "No picks scored yet.", meta: ""};
    return {meta: plural(sc.length, "pick"), line: ex.length ? `${ex.filter(r => r.excess > 0).length} of ${ex.length} ahead of SPY` : "Waiting for the first prices"};
  }
  if (k === "watchlist") {
    const W = I.watchlist || {};
    return W.n_accounts ? {meta: plural(W.n_accounts, "account"), line: `${W.n_core || 0} read every weekday morning`} : {line: "No sources listed.", meta: ""};
  }
  if (k === "lab") {
    const L = DATA && DATA.lab, r = L && (L.runs || [])[0];
    return L ? {meta: L.n_trials ? `${fmtN(L.n_trials)} tried` : "", line: r ? `${runName(r.id)} · ${RUN_STATE[r.status] || r.status}` : "Paused forex lab, read-only."} : {line: "Paused forex lab, read-only.", meta: ""};
  }
  return {line: "Lock this device", meta: ""};
}
const NAV_MAIN = ["today", "news", "insider", "portfolio", "deepdives", "scorecard", "watchlist"];
function navRow(k, cur) {
  const p = preview(k), name = k === "lab" ? "Lab" : k === "settings" ? "Settings" : TAB_LABEL[k];
  const inner = `${navIco(k)}<span class="nm-txt"><span class="nm-top"><span class="nm-name">${esc(name)}</span>${p.meta ? `<span class="nm-meta">${esc(p.meta)}</span>` : ""}</span>
    <span class="nm-prev">${esc(p.line)}</span></span>${p.thumb || ""}`;
  return k === "settings" ? `<button class="nm-row" type="button" data-k="settings">${inner}</button>`
    : `<a class="nm-row" href="#${k}" data-k="${k}"${k === cur ? ' aria-current="page"' : ""}>${inner}</a>`;
}
let MENU_OPEN = false;
const menuEl = () => $("#navmenu"), menuRows = () => $$("#nm-list .nm-row");
function renderMenu() {
  const rt = route(), cur = rt.tab === "dd" ? "deepdives" : rt.tab;
  $("#nm-list").innerHTML = `<div class="nm-inner">${NAV_MAIN.map(k => navRow(k, cur)).join("")}
    <div class="nm-div" role="separator"></div>${navRow("lab", cur)}${navRow("settings", cur)}</div>`;
  $("#nm-fresh").textContent = DATA ? (OFFLINE ? "Offline, updated " : "Updated ") + ago(DATA.generated_utc) : "";
}
function maskList() {
  const l = $("#nm-list"); if (!l) return;
  l.classList.toggle("fade-t", l.scrollTop > 2);
  l.classList.toggle("fade-b", l.scrollTop + l.clientHeight < l.scrollHeight - 2);
}
function openMenu() {
  if (!UNLOCKED || MENU_OPEN) return;
  MENU_OPEN = true;
  renderMenu();
  const root = menuEl(), bg = root.querySelector(".nm-bg"), panel = root.querySelector(".nm-panel");
  root.hidden = false;
  document.documentElement.classList.add("menu-open");
  setInert(true);
  $("#menubtn").setAttribute("aria-expanded", "true");
  maskList();
  G && G.killTweensOf([bg, panel, ...menuRows()]);
  if (moving()) {
    // opacity (not autoAlpha) so rows stay focusable from the first frame
    G.fromTo(bg, {opacity: 0}, {opacity: 1, duration: .24, ease: "power1.out"});
    G.fromTo(panel, {opacity: 0, x: -18, scale: .97, transformOrigin: "0% 0%"},
      {opacity: 1, x: 0, scale: 1, duration: .5, ease: "back.out(1.1)", clearProps: "scale"});
    G.fromTo(menuRows(), {opacity: 0, x: -8}, {opacity: 1, x: 0, duration: .3, stagger: .022, delay: .05, ease: "power2.out", clearProps: "transform,opacity"});
  } else if (G) G.set([bg, panel], {opacity: 1, x: 0, scale: 1});
  const cur = $("#nm-list [aria-current]") || menuRows()[0];
  setTimeout(() => cur && cur.focus({preventScroll: false}), moving() ? 30 : 0);
}
function closeMenu(o = {}) {
  if (!MENU_OPEN) return Promise.resolve();
  MENU_OPEN = false;
  const root = menuEl(), bg = root.querySelector(".nm-bg"), panel = root.querySelector(".nm-panel");
  $("#menubtn").setAttribute("aria-expanded", "false");
  setInert(false);
  document.documentElement.classList.remove("menu-open");
  return new Promise(res => {
    const done = () => {
      root.hidden = true;
      if (G) G.set([panel, bg, $("#nm-list .nm-inner")].filter(Boolean), {clearProps: "all"});
      if (o.focus !== false) { const b = !$("#topback").hidden ? $("#topback") : $("#menubtn"); b.focus({preventScroll: true}); }
      res();
    };
    if (G) G.killTweensOf([bg, panel]);
    if (o.instant || !moving()) return done();
    const v = o.velocity || 0;                                   // px/ms from a swipe: keep the flick's speed
    const dur = v < -0.3 ? Math.max(.12, Math.min(.26, (panel.offsetWidth * .6) / (-v * 1000))) : .2;
    G.to(panel, {opacity: 0, x: v < -0.3 ? -panel.offsetWidth * .6 : -18, scale: v < -0.3 ? 1 : .97, duration: dur, ease: v < -0.3 ? "power1.out" : "power2.in"});
    G.to(bg, {opacity: 0, duration: dur + .04, ease: "power1.in", onComplete: done});
  });
}
// iOS-style rubber band: resistance grows the further you pull, never past `lim`
const rubber = (d, lim) => Math.sign(d) * (1 - 1 / (Math.abs(d) * .55 / lim + 1)) * lim;
(function bindMenu() {
  const root = menuEl(), panel = root.querySelector(".nm-panel"), list = $("#nm-list");
  root.addEventListener("click", e => {
    if (e.target.closest("[data-close]")) { e.preventDefault(); closeMenu(); return; }
    const row = e.target.closest(".nm-row"); if (!row) return;
    if (panel._dragged) { e.preventDefault(); return; }
    if (row.dataset.k === "settings") { e.preventDefault(); closeMenu({focus: true}).then(() => settings()); return; }
    if (row.getAttribute("href") === curHash()) { e.preventDefault(); closeMenu(); }
    // other rows: the hash change closes the menu
  });
  root.addEventListener("keydown", e => {
    if (!MENU_OPEN) return;
    const rows = menuRows(), i = rows.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); closeMenu(); return; }
    const go = n => { e.preventDefault(); rows[(n + rows.length) % rows.length].focus(); };
    if (e.key === "ArrowDown") return go(i < 0 ? 0 : i + 1);
    if (e.key === "ArrowUp") return go(i < 0 ? rows.length - 1 : i - 1);
    if (e.key === "Home") return go(0);
    if (e.key === "End") return go(rows.length - 1);
    if (e.key === "Tab") {                                      // keep focus inside the drawer
      const f = focusables(panel), first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  list.addEventListener("scroll", maskList, {passive: true});
  window.addEventListener("resize", () => { if (MENU_OPEN) maskList(); });
  // touch: swipe left closes (the drawer follows the finger, a right pull meets resistance);
  // vertical pulls past either end of the list stretch with resistance and spring back
  let t0 = null;
  panel.addEventListener("touchstart", e => {
    if (e.touches.length !== 1) { t0 = null; return; }
    const p = e.touches[0];
    t0 = {x: p.clientX, y: p.clientY, axis: null, hist: [[p.clientX, performance.now()]], top: list.scrollTop <= 0,
      bottom: list.scrollTop + list.clientHeight >= list.scrollHeight - 1, inList: list.contains(e.target), dy: 0};
    panel._dragged = false;
  }, {passive: true});
  panel.addEventListener("touchmove", e => {
    if (!t0 || !MENU_OPEN) return;
    const p = e.touches[0], dx = p.clientX - t0.x, dy = p.clientY - t0.y;
    if (!t0.axis && Math.hypot(dx, dy) > 8) t0.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    if (t0.axis === "x") {
      e.preventDefault(); panel._dragged = true;
      t0.hist.push([p.clientX, performance.now()]); if (t0.hist.length > 5) t0.hist.shift();
      const x = dx < 0 ? dx : rubber(dx, 24);
      if (G) G.set(panel, {x}); else panel.style.transform = `translateX(${x}px)`;
    } else if (t0.axis === "y" && t0.inList && ((dy > 0 && t0.top) || (dy < 0 && t0.bottom))) {
      e.preventDefault(); t0.dy = dy;
      const inner = list.querySelector(".nm-inner"); if (inner && G) G.set(inner, {y: rubber(dy, 90)});
    }
  }, {passive: false});
  panel.addEventListener("touchend", () => {
    if (!t0) return;
    const t = t0; t0 = null;
    if (t.axis === "x") {
      const h = t.hist, a = h[0], b = h[h.length - 1], v = (b[0] - a[0]) / Math.max(1, b[1] - a[1]);
      const x = G ? +G.getProperty(panel, "x") : 0;
      if (x < -70 || v < -0.45) closeMenu({velocity: Math.min(v, -0.31)});
      else if (G && moving()) G.to(panel, {x: 0, duration: .45, ease: "power3.out"}); else if (G) G.set(panel, {x: 0}); else panel.style.transform = "";
      setTimeout(() => { panel._dragged = false; }, 60);
    } else if (t.axis === "y" && t.dy) {
      const inner = list.querySelector(".nm-inner");
      if (inner && G) moving() ? G.to(inner, {y: 0, duration: .5, ease: "power3.out"}) : G.set(inner, {y: 0});
    }
  });
  // desktop wheel past the ends: the same resistance, then spring back
  let wy = 0, wt = null;
  list.addEventListener("wheel", e => {
    const inner = list.querySelector(".nm-inner"); if (!inner || !G || !moving()) return;
    const atTop = list.scrollTop <= 0 && e.deltaY < 0, atBot = list.scrollTop + list.clientHeight >= list.scrollHeight - 1 && e.deltaY > 0;
    if (!atTop && !atBot) return;
    wy = Math.max(-160, Math.min(160, wy - e.deltaY * .5));
    G.set(inner, {y: rubber(wy, 60)});
    clearTimeout(wt); wt = setTimeout(() => { wy = 0; G.to(inner, {y: 0, duration: .5, ease: "power3.out"}); }, 120);
  }, {passive: true});
})();

/* ---------- sheets (dialog: focus trapped, page behind is inert, Escape closes) ---------- */
const focusables = root => Array.from(root.querySelectorAll('button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'));
function setInert(on) { [".top", "#view"].forEach(s => { const el = $(s); if (el) el.inert = on; }); }
function sheet(html) {
  const bg = document.createElement("div"); bg.className = "sheet-bg";
  bg.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sh-t"><div class="grab" aria-hidden="true"></div>${html}</div>`;
  const panel = bg.querySelector(".sheet");
  const prev = document.activeElement;
  bg.close = () => new Promise(res => {
    if (bg._closing) return res();
    bg._closing = true;
    document.removeEventListener("keydown", onKey);
    setInert(false);
    const done = () => { bg.remove(); if (prev && prev.focus) prev.focus(); res(); };
    if (!moving()) return done();
    G.to(panel, {yPercent: 100, duration: .24, ease: "power2.in"});
    G.to(bg, {autoAlpha: 0, duration: .24, onComplete: done});
  });
  const onKey = e => {
    if (e.key === "Escape") { e.preventDefault(); bg.close(); return; }
    if (e.key !== "Tab") return;                     // keep focus inside the sheet
    const f = focusables(panel); if (!f.length) return;
    const first = f[0], last = f[f.length - 1], inside = panel.contains(document.activeElement);
    if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus(); }
  };
  document.addEventListener("keydown", onKey);
  setInert(true);
  bg.onclick = e => { if (e.target === bg) bg.close(); };
  document.body.appendChild(bg);
  if (moving()) { G.from(bg, {autoAlpha: 0, duration: .22}); G.from(panel, {yPercent: 100, duration: .42, ease: "power3.out"}); }
  setTimeout(() => { const f = panel.querySelector("button"); if (f) f.focus({preventScroll: true}); }, 50);
  return bg;
}
function settings() {
  const bg = sheet(`<h2 id="sh-t">Settings</h2>
    <button class="btn danger" id="locknow" type="button">Lock Desk Buddy</button>
    <p class="small muted">Hides the desk on this device until the passcode is entered again.</p>
    <hr>
    <a class="linkrow" href="#lab" id="labl"><span class="lr-txt"><b>Lab archive</b><span>The paused forex research lab, read-only.</span></span>${CHEV}</a>
    <p class="small muted">Research notes, not advice. Desk Buddy can't buy, sell or move money. Days are Pacific time.</p>
    <button class="btn outline" id="close" type="button">Close</button>`);
  bg.querySelector("#locknow").onclick = async () => { await bg.close(); lockApp(); };
  bg.querySelector("#labl").onclick = async e => { e.preventDefault(); await bg.close(); location.hash = "#lab"; };
  bg.querySelector("#close").onclick = () => bg.close();
}

/* ---------- boot ---------- */
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
NAV_STACK = [curHash()];
// a small in-app stack: back (on-screen, browser, iOS edge-swipe) returns to the list at the same scroll position
window.addEventListener("hashchange", e => {
  const next = route(), prev = CUR_TAB, h = curHash();
  let oldH = NAV_STACK[NAV_STACK.length - 1];
  try { oldH = new URL(e.oldURL).hash || "#today"; } catch (err) {}
  SCROLLS[oldH] = scrollY;
  const popped = NAV_STACK.length > 1 && NAV_STACK[NAV_STACK.length - 2] === h;
  if (popped) NAV_STACK.pop(); else { NAV_STACK.push(h); if (NAV_STACK.length > 30) NAV_STACK.shift(); }
  const dir = TABS.includes(next.tab) && TABS.includes(prev) ? TABS.indexOf(next.tab) - TABS.indexOf(prev) : 0;
  $("#tip").hidden = true;
  const fromMenu = MENU_OPEN;
  if (fromMenu) closeMenu({focus: false});
  const restore = popped && SCROLLS[h] != null ? SCROLLS[h] : 0;
  render({dir: prev && dir ? dir : 0, fade: !dir, scroll: restore});
  if (fromMenu) { const b = !$("#topback").hidden ? $("#topback") : $("#menubtn"); b.focus({preventScroll: true}); }
  if (!moving()) scrollTo(0, restore);                        // animated renders restore inside paint()
});
$("#topback").onclick = goBack;
$("#menubtn").onclick = () => MENU_OPEN ? closeMenu() : openMenu();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
if (localStorage.getItem(KEY_STORE)) {
  BOOTING = true; document.body.classList.remove("locked");
  $("#view").innerHTML = skeleton(); $("#fresh").textContent = "";
}
load(); setInterval(load, 5 * 60 * 1000);
setInterval(() => { if (UNLOCKED) setFresh(); }, 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
