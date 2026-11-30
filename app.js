/* Desk Buddy: private, read-only investment research desk (daily leads, news briefing, insider filings, read-only paper book, deep-dives,
   scorecard vs SPY, watchlist)
   plus the paused forex Lab as an archive. Research notes only: no buy buttons, no broker links, no order code. */
const KEY_STORE = "deskbuddy_key";            // raw AES key, local to this device
const KDF_STORE = "deskbuddy_kdf";
const TABS = ["today", "news", "crypto", "insider", "portfolio", "deepdives", "scorecard", "watchlist"];
const OLD_ROUTES = {home: "today", feed: "today", bots: "today", learn: "today"};
let DATA = null, ENVELOPE = null, UNLOCKED = false, OFFLINE = false, WL_FILTER = "all";
let ENTRANCE = true;                          // one entrance per launch / unlock
let CUR_TAB = null;

/* ---------- glossary (Lab archive terms only) ---------- */
const GLOSS = [
  ["R", "The amount a trade risked. +2R means it won twice what it risked. −1R means it lost exactly what it risked."],
  ["backtest", "Running an idea on past prices to see how it would have done."],
  ["lab", "Where forex ideas that passed the backtest traded a demo account with tiny bets. Paused."],
  ["study", "The note found enough to keep researching. Read the full note before forming any view."],
  ["watch", "Interesting, but the evidence is not there yet. The desk keeps an eye on it."],
  ["pass", "Not worth more research time right now."],
  ["13F", "A quarterly report of the stock positions a large fund manages, filed up to 45 days after the quarter ends."],
  ["Form 4", "A filing that shows a company's executive or director changing their own stake. It is due within two business days."],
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
const lowDay = d => dayLabel(d).replace(/^(Today|Yesterday)$/, m => m.toLowerCase());
/* one freshness rule everywhere: the day a filing or post became public, counted in desk days ("filed 12 days ago") */
const daysSince = d => Math.round((dayNoon(deskDay(new Date())) - dayNoon(d)) / 86400000);
const agoDay = d => { const n = daysSince(d); return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`; };
const dayOf = v => (String(v || "").match(/\d{4}-\d{2}-\d{2}/) || [null])[0];
const longDay = d => dayNoon(d).toLocaleDateString("en-US", {timeZone: DESK_TZ, weekday: "long", month: "short", day: "numeric"});
/* the next close after which new prices can exist: today before 1 PM Pacific on a weekday, else the next weekday */
function nextClose() {
  const now = new Date(), today = deskDay(now), wd = d => dayNoon(d).getUTCDay();
  const hour = +now.toLocaleString("en-US", {timeZone: DESK_TZ, hour: "numeric", hour12: false});
  if (wd(today) >= 1 && wd(today) <= 5 && hour < 13) return {d: today, label: "today"};
  let d = shiftDay(today, 1);
  while (wd(d) === 0 || wd(d) === 6) d = shiftDay(d, 1);
  return {d, label: d === shiftDay(today, 1) ? "tomorrow, " + dateShortD(d) : longDay(d)};
}
const closeWord = nc => nc.label === "today" ? "today's close" : nc.d === shiftDay(deskDay(new Date()), 1) ? "tomorrow's close"
  : dayNoon(nc.d).toLocaleDateString("en-US", {timeZone: DESK_TZ, weekday: "long"}) + "'s close";
const dateShortD = d => dayNoon(d).toLocaleDateString("en-US", {timeZone: DESK_TZ, month: "short", day: "numeric"});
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
function killView() {
  VIEW_TWEENS.forEach(t => t.kill()); VIEW_TWEENS = [];
  if (REVEAL_IO) { REVEAL_IO.disconnect(); REVEAL_IO = null; }
}
let REVEAL_IO = null;

/* ---------- term tips ---------- */
document.addEventListener("click", e => {
  const t = e.target.closest(".term"), tip = $("#tip");
  if (t && TERMS[t.dataset.t]) {
    const [w, d] = TERMS[t.dataset.t];
    tip.innerHTML = `<b>${esc(w[0].toUpperCase() + w.slice(1))}</b>${esc(d)}`;
    tip.setAttribute("aria-live", "polite");
    tip.hidden = false;
    if (moving()) G.fromTo(tip, {autoAlpha: 0, y: 8}, {autoAlpha: 1, y: 0, duration: .2, ease: "power2.out"});
    clearTimeout(tip._t); tip._t = setTimeout(() => tip.hidden = true, 7000);
    e.stopPropagation();
  } else tip.hidden = true;
});
document.addEventListener("keydown", e => {                   // term chips are buttons for the keyboard too
  const t = e.target.closest && e.target.closest(".term[role=button]");
  if (t && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); t.click(); }
});
// a word with a tap-to-explain meaning (research-only); never used inside a link
const termTag = (key, html, cls = "") => `<span class="term tterm ${cls}" data-t="${esc(key.toLowerCase())}" role="button" tabindex="0" aria-label="${esc(TERMS[key.toLowerCase()] ? TERMS[key.toLowerCase()][0] : key)}: what it means">${html}</span>`;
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
  localStorage.removeItem(SEEN_KEY); sessionStorage.removeItem(SEEN_BASE);
  DATA = null; UNLOCKED = false; ENTRANCE = true; SECTOR = "";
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
  SECTOR = ""; navReset(!location.hash || route().tab === "lab" ? "#today" : curHash());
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
// verdict tags share the research tones (study = strong, watch = mixed, pass = weak); the word is always shown
const VD_TONE = {study: "tc-strong", watch: "tc-mixed", pass: "tc-weak"};
const verdictTag = (v, plainTone, explain) => {
  const cls = `vd ${v ? "vd-" + esc(v) : "vd-none"}${v && !plainTone && VD_TONE[v] ? " tinted " + VD_TONE[v] : ""}`;
  return v && explain ? termTag(v, VERDICT[v][0], cls) : `<span class="${cls}">${v ? VERDICT[v][0] : "No verdict yet"}</span>`;
};
// inline markdown for note text: escape first, then bold, code and UNVERIFIED marks. No links are ever made from note text.
const md = s => esc(plain(s).replace(/^#{1,6}\s+/, "")).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "$1")
  .replace(/\*\*|`/g, "").replace(/\bUNVERIFIED\b/g, '<span class="unv">Unverified</span>');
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

/* ---------- sections: every screen is a list of named sections, each with a short header and a one-line subtitle.
   orient() turns them into sticky jump chips, the top-bar subtitle and the menu's section rows. ---------- */
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
function blk(tab, title, sub, body, o = {}) {
  const id = `s-${tab}-${o.id || slug(title)}`;
  const head = o.bare ? "" : `<header class="blk-h ent"><h2 id="${id}-h" tabindex="-1">${esc(title)}${o.count != null ? `<span class="blk-n num">${esc(o.count)}</span>` : ""}</h2>${sub ? `<p class="blk-sub">${sub}</p>` : ""}</header>`;
  return `<section class="blk" id="${id}"${o.hidden ? " hidden" : ""} data-sec="${esc(title)}" data-chip="${esc(o.chip || title)}"${o.count != null ? ` data-count="${esc(o.count)}"` : ""}${o.bare ? "" : ` aria-labelledby="${id}-h"`}>${head}${body}</section>`;
}
/* long text: clamp to a few lines with a "More" control; optional extra detail stays hidden behind the same control */
let XID = 0;
function expand(lead, extra, o = {}) {
  const c = lead ? "c" + (++XID) : "", x = extra ? "x" + (++XID) : "";
  if (!lead && !extra) return "";
  const more = o.more || "More";
  return `${lead ? `<p class="clamp l${o.lines || 2}${o.cls ? " " + o.cls : ""}" id="${c}">${lead}</p>` : ""}${extra ? `<div class="xbody" id="${x}" hidden>${extra}</div>` : ""}<button class="morebtn" type="button" aria-expanded="false" aria-controls="${[c, x].filter(Boolean).join(" ")}" data-more="${esc(more)}"${c ? ` data-c="${c}"` : ""}${x ? ` data-x="${x}"` : ""}${extra ? "" : " hidden"}>${esc(more)}</button>`;
}
function fitMore() {                                            // show "More" only where the clamp actually cuts text
  $$("#view .morebtn[data-c]:not([data-x])").forEach(b => {
    const c = document.getElementById(b.dataset.c);
    if (c && !c.classList.contains("open")) b.hidden = !(c.scrollHeight > c.clientHeight + 2);
  });
}
document.addEventListener("click", e => {
  const b = e.target.closest(".morebtn"); if (!b) return;
  const open = b.getAttribute("aria-expanded") !== "true";
  b.setAttribute("aria-expanded", open);
  b.textContent = open ? "Less" : b.dataset.more || "More";
  const c = b.dataset.c && document.getElementById(b.dataset.c), x = b.dataset.x && document.getElementById(b.dataset.x);
  if (c) c.classList.toggle("open", open);
  if (x) {
    x.hidden = !open;
    if (open && moving()) track(G.fromTo(x, {autoAlpha: 0, y: 8}, {autoAlpha: 1, y: 0, duration: .26, ease: "power2.out", clearProps: "transform,opacity,visibility"}));
  }
});
window.addEventListener("resize", () => { if (UNLOCKED) fitMore(); });

/* ---------- research colour language: Strong / Mixed / Weak research. Colour is never the only cue: every tag
   carries its word and a three-step meter. Research ranking, not trade signals. ---------- */
const TIERS = [[60, "strong", "Strong"], [30, "mixed", "Mixed"], [-Infinity, "weak", "Weak"]];
const tierOf = s => TIERS.find(t => (Number(s) || 0) >= t[0]);
const STEPS = {strong: 3, mixed: 2, weak: 1};
const METER = n => `<svg class="meter" viewBox="0 0 14 12" aria-hidden="true">${[0, 1, 2].map(i => `<rect x="${i * 5}" y="${8 - i * 3}" width="3.4" height="${4 + i * 3}" rx="1"${i < n ? ' class="on"' : ""}/>`).join("")}</svg>`;
function tierTag(score) { const [, k, w] = tierOf(score); return `<span class="tier tc-${k}">${METER(STEPS[k])}${w}<span class="sr"> research</span></span>`; }
const TIER_LEGEND = `<ul class="tlegend" aria-label="Score bands">
  <li class="tc-strong">${METER(3)}<b>Strong research</b><span class="num">60 and up</span></li>
  <li class="tc-mixed">${METER(2)}<b>Mixed research</b><span class="num">30 to 59</span></li>
  <li class="tc-weak">${METER(1)}<b>Weak research</b><span class="num">under 30</span></li></ul>`;
// scorecard: excess vs SPY in the same three tones, always with its sign; within 1 point counts as even
const xsTier = v => v == null || isNaN(v) ? "" : v >= 1 ? "tc-strong" : v <= -1 ? "tc-weak" : "tc-mixed";

/* ---------- Today: daily leads ---------- */
const DISP = {queue: "Queued for a note", covered: "Already has a note", ignore: "Noted, no action", other: ""};
function leadItem(it, id) {
  const url = safeUrl(it.url);
  const pd = dayOf(it.post_date), filing = /13F|Form 4|EDGAR|PTR|filing/i.test(it.source || "");
  const meta = [it.source ? esc(plain(it.source)) : "", pd ? `${filing ? "Filed" : "Posted"} ${esc(dateShortD(pd))}, ${agoDay(pd)}` : ""].filter(Boolean);
  const disp = it.disp_key ? DISP[it.disp_key] || plain(it.disposition) : (it.disposition ? plain(it.disposition) : "");
  const m = url ? mediaOf(it.url, url) : {}, mono = monoOf(it.source || hostOf(url), url);
  // card hierarchy: bold topic, a two-line summary, then the why / check / notes behind one "More"
  const extra = [it.why ? `<p class="lead-why">${md(it.why)}</p>` : "", it.verify ? `<p class="lead-check"><span>Check</span>${md(it.verify)}</p>` : "",
    ...(it.notes || []).map(n => `<p class="lead-note">${md(n)}</p>`)].join("");
  const tk = leadTicker(it);
  return `<article class="lead ent${url ? " card" : ""}"${id ? ` id="${esc(id)}"` : ""}${tk ? ` data-tk="${esc(tk)}"` : ""}>
    <div class="lead-top"><h3 class="tk">${esc(plain(it.topic))}</h3>${disp ? `<span class="disp d-${esc(it.disp_key || "other")}">${esc(disp)}</span>` : ""}</div>
    <div class="nc-row"><div class="nc-body">${expand(it.what ? md(it.what) : "", extra, {cls: "lead-what"})}</div>${url && httpsOnly(m.img) ? thumbHTML(m, mono, "t-sq") : ""}</div>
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
    if (l && !seen.has(l)) {
      seen.add(l);
      const key = /^13F/.test(l) ? "13F" : /^Form 4/.test(l) ? "Form 4" : null;
      out.push(key ? termTag(key, esc(l), "schip") : `<span class="schip">${esc(l)}</span>`);
    }
  });
  return out.join("");
}
// filed date when the desk's notes state it; otherwise the age of the underlying event, labelled as such
const freshLbl = r => r.filed ? "Filed " + agoDay(r.filed) : r.freshness_days == null ? "" : r.freshness_days === 0 ? "From today" : `From ${r.freshness_days} day${r.freshness_days === 1 ? "" : "s"} ago`;
const SIG_SHOWN = 5;                                           // the rest sit behind "Show all"
function sigRow(r, leadIds, i) {
  const d = ddFor(r.ticker), lead = !d && leadIds[r.ticker], tone = tierOf(r.score)[1];
  const tk = d ? `<a class="sig-tk" href="#dd/${encodeURIComponent(d.id)}" aria-label="${esc(r.ticker)}: open the deep-dive">${esc(r.ticker)}</a>`
    : lead ? `<button class="sig-tk" type="button" data-jump="${esc(lead)}" aria-label="${esc(r.ticker)}: jump to the flagged lead">${esc(r.ticker)}</button>`
    : `<button class="sig-tk" type="button" data-tk-sheet="${esc(r.ticker)}" aria-label="${esc(r.ticker)}: where it shows up on the desk">${esc(r.ticker)}</button>`;
  // one tone per row: the score band. The deep-dive verdict stays a neutral outline here so two colours never compete.
  const fl = freshLbl(r), fresh = fl ? `<span class="sig-fresh num">${esc(fl)}</span>` : "";
  return `<li class="sig tc-${tone}" id="sig-${esc(r.ticker)}" data-tk="${esc(r.ticker)}"${i >= SIG_SHOWN ? " hidden" : ""}>
    <div class="sig-top">${tk}<span class="sig-meta">${r.dd_verdict ? verdictTag(r.dd_verdict, true, true) : ""}</span>
      <span class="sig-score">${tierTag(r.score)}<span class="sig-bar" aria-hidden="true"><i style="transform:scaleX(${(r.score / 100).toFixed(2)})"></i></span><b class="num"><span class="sr">Score </span>${r.score}<span class="sr"> of 100</span></b></span></div>
    ${r.reason ? `<button class="sig-why" type="button" aria-expanded="false">${esc(plain(r.reason))}</button>` : ""}
    ${fresh || (r.sources || []).length ? `<div class="schips" aria-label="Freshness and sources">${fresh}${srcChips(r.sources)}</div>` : ""}
  </li>`;
}
function signalsBody(leadIds) {
  const S = SIGNALS(), rows = S.rows || [];
  if (!rows.length) return `<p class="quiet ent">No research ranking yet. Research ranking, not trade signals.</p>`;
  const n = S.n_total || rows.length;
  return `${sectorBar()}<p class="sig-note ent">Research ranking, not trade signals. ${n > rows.length ? `Top ${rows.length} of ${n}` : `${rows.length} name${rows.length === 1 ? "" : "s"}`}${S.as_of ? `, scored ${esc(dateShort(S.as_of))}` : ""}.</p>
    ${TIER_LEGEND}
    <ol class="siglist ent" id="siglist">${rows.map((r, i) => sigRow(r, leadIds, i)).join("")}</ol>
    ${rows.length > SIG_SHOWN ? `<button class="showall" type="button" aria-controls="siglist" aria-expanded="false">Show all ${rows.length}</button>` : ""}`;
}
function showAllRanking(open, animate) {
  const all = $(".showall"), extra = $$("#siglist .sig").slice(SIG_SHOWN);
  if (!all) return;
  extra.forEach(li => li.hidden = !open);
  all.setAttribute("aria-expanded", open);
  all.textContent = open ? "Show top " + SIG_SHOWN : "Show all " + $$("#siglist .sig").length;
  if (open && animate && moving()) track(G.fromTo(extra, {autoAlpha: 0, y: 8}, {autoAlpha: 1, y: 0, duration: .3, ease: "power2.out", clearProps: "transform,opacity,visibility"}));
}
function bindToday() {
  $$(".sig-why").forEach(b => b.onclick = () => b.setAttribute("aria-expanded", b.getAttribute("aria-expanded") !== "true"));
  const all = $(".showall");
  if (all) all.onclick = () => { showAllRanking(all.getAttribute("aria-expanded") !== "true", true); spy(true); };
  $$(".secbar [data-sector]").forEach(b => b.onclick = () => { setSector(b.dataset.sector === SECTOR ? "" : b.dataset.sector, true); });
  const x = $("#start .start-x");
  if (x) x.onclick = () => {
    try { localStorage.setItem(START_KEY, "1"); } catch (e) {}
    const card = $("#start"), done = () => { card.remove(); orient(false); };
    if (!moving()) return done();
    track(G.to(card, {autoAlpha: 0, scale: .97, duration: .18, ease: "power2.in", transformOrigin: "50% 0%", onComplete: done}));
  };
  applySector(false);
  fillSince();
}
function today() {
  const I = INV(), days = I.leads || [], latest = days[0];
  const fullDate = dayNoon(deskDay(new Date())).toLocaleDateString("en-US", {timeZone: DESK_TZ, weekday: "long", month: "long", day: "numeric"});
  const leadIds = {}, idFor = it => {                         // newest lead per ticker gets an anchor
    const t = leadTicker(it); if (!t || leadIds[t]) return null;
    return (leadIds[t] = "lead-" + t);
  };
  let body, nLeads = 0;
  if (!days.length) {
    body = `<div class="empty ent"><b>Nothing flagged yet.</b>The scan reads the daily sources each weekday morning. Next scan: ${esc(nextScan())}.</div>`;
  } else {
    body = days.map((d, i) => {
      const n = d.n_items || d.items.length; nLeads += n;
      return `${days.length > 1 || i > 0 ? `<h3 class="day ent">${esc(dayLabel(d.date, {weekday: "long"}))}<span>${n} flagged</span></h3>` : ""}
        <div class="leads">${d.items.length ? d.items.map(it => leadItem(it, idFor(it))).join("") : `<p class="quiet">Nothing worth noting.</p>`}</div>
        ${d.scanned && i === 0 ? `<details class="howgot ent"><summary>How this was gathered</summary><p>Read from ${esc(plain(d.scanned))}.</p></details>` : ""}`;
    }).join("");
  }
  const sub = `${esc(fullDate)}. Leads tell us where to look, never what to own.`;
  const insD = (INSIDER().days || [])[0], insN = insD ? insD.n_items : 0;
  const nd = (NEWS().days || [])[0], top = nd && nd.sections.flatMap(s => s.items)[0];
  const cnN = (CRYPTO().items || []).length, cnTop = (CRYPTO().items || [])[0];
  const dd = (I.deepdives || [])[0], sc = I.scorecard || [], ahead = sc.filter(r => r.excess != null && r.excess > 0).length;
  const S = SIGNALS(), picks = signalsBody(leadIds);
  const desk = `<ul class="ledger links ent">
      <li><a href="${dd ? "#dd/" + encodeURIComponent(dd.id) : "#deepdives"}"><span class="k">Latest note</span><span class="v">${dd ? `${esc(dd.ticker)} ${verdictTag(dd.verdict)}` : "None yet"}</span>${CHEV}</a></li>
      <li><a href="#news"><span class="k">Top headline${top ? `<small>${esc(plain(top.headline))}</small>` : ""}</span><span class="v">${nd ? `<span class="num">${nd.n_items}</span> stories` : "None yet"}</span>${CHEV}</a></li>
      ${cnTop ? `<li><a href="#crypto"><span class="k">Crypto, XRP first<small>${esc(plain(cnTop.headline))}</small></span><span class="v"><span class="num">${cnN}</span> stories</span>${CHEV}</a></li>` : ""}
      <li><a href="#insider"><span class="k">Insider filings</span><span class="v">${insN ? `<span class="num">${insN}</span> from ${esc(dateShort(insD.date))}` : "None yet"}</span>${CHEV}</a></li>
      <li><a href="#deepdives"><span class="k">Waiting for a note</span><span class="v num">${(I.queue || []).length}</span>${CHEV}</a></li>
      <li><a href="#scorecard"><span class="k">Picks vs SPY</span><span class="v">${sc.length ? `<span class="num">${ahead} of ${sc.length}</span> ahead` : "None yet"}</span>${CHEV}</a></li>
    </ul>`;
  const fl = flaggedName();
  return `<h1 class="page-title ent">Today</h1><p class="page-sub ent">${sub}</p>${takeaway()}${startHere()}<div class="jb-slot"></div>
    ${blk("today", "Top research picks", "Names where the public evidence lines up best, scored out of 100.", picks, {chip: "Top picks", id: "picks", count: (S.rows || []).length || null})}
    ${blk("today", fl, "Leads the morning scan picked out. Tap More for the why.", body, {id: "leads", chip: "Flagged", count: nLeads || null})}
    ${blk("today", "Worth reading", "Shortcuts to the latest note, headlines and filings.", desk, {id: "reading"})}${notAdvice}`;
}

/* ---------- "Flagged today": the leads are new to the desk, not new to the world ---------- */
function flaggedName() {
  const d = (INV().leads || [])[0];
  if (!d || d.date === deskDay(new Date())) return "Flagged today";
  return "Flagged " + dayLabel(d.date, {weekday: "long"}).replace(/^Yesterday$/, "yesterday");
}

/* ---------- Today takeaway: one human line, plus what changed since this device last opened the desk ----------
   The last-seen snapshot (ranking scores, flagged topics, filing keys, deep-dive ids) is stored on this device only,
   AES-GCM encrypted with the same device key as the desk. No network, no identifiers. */
const SEEN_KEY = "deskbuddy_seen", SEEN_BASE = "deskbuddy_seen_base", START_KEY = "deskbuddy_start_done";
const tlist = a => a.length <= 2 ? a.join(" and ") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
const insKeys = () => (INSIDER().days || []).flatMap(d => d.sections.flatMap(s => s.items.map(it => `${s.key}|${plain(it.who || "")}|${it.filed || d.date}`)));
function snapNow() {
  return {t: Date.now(), rank: Object.fromEntries((SIGNALS().rows || []).map(r => [r.ticker, r.score])),
    leads: (INV().leads || []).flatMap(d => d.items.map(it => d.date + "|" + plain(it.topic))),
    filings: insKeys(), dds: (INV().deepdives || []).map(d => d.id)};
}
function takeaway() {
  const rows = SIGNALS().rows || [], top = rows[0], today = deskDay(new Date());
  const ld = (INV().leads || [])[0], nFlag = ld && ld.date === today ? (ld.n_items || ld.items.length) : 0;
  const idd = (INSIDER().days || [])[0], nFil = idd && idd.date === today ? idd.n_items : 0;
  const nDd = (INV().deepdives || []).filter(d => d.date === today).length;
  const fresh = [nFlag ? `${nFlag} flagged` : "", nFil ? plural(nFil, "filing") : "", nDd ? plural(nDd, "deep-dive") : ""].filter(Boolean);
  let one;
  if (!top) one = "No ranking yet today.";
  else {
    const d = ddFor(top.ticker), [, k, w] = tierOf(top.score);
    const name = d ? `<a href="#dd/${encodeURIComponent(d.id)}">${esc(top.ticker)}</a>` : `<button type="button" class="tklink" data-tk-sheet="${esc(top.ticker)}">${esc(top.ticker)}</button>`;
    one = `Best-supported name: ${name}, <span class="tw tc-${k}">${w} research ${top.score}</span>${top.dd_verdict ? `, verdict ${VERDICT[top.dd_verdict][0]}` : ", no note yet"}.`;
  }
  return `<section class="takeaway ent" aria-label="Today in two lines"><p class="tk-1">${one}${fresh.length ? ` New today: ${fresh.join(", ")}.` : ""}</p>
    <p class="tk-2" id="since"><span class="dot" aria-hidden="true"></span><span class="since-t">Checking what changed…</span></p></section>`;
}
function sinceWhen(t) {
  const d = deskDay(t), today = deskDay(new Date());
  if (d === today) return "Since earlier today";
  if (d === shiftDay(today, -1)) return "Since yesterday";
  return daysSince(d) < 7 ? "Since " + dayNoon(d).toLocaleDateString("en-US", {timeZone: DESK_TZ, weekday: "long"}) : "Since " + dateShortD(d);
}
function diffLine(base) {
  if (!base) return "First visit on this device. From your next visit, this line shows what changed.";
  const now = snapNow(), parts = [];
  const br = base.rank || {}, nr = now.rank;
  const added = Object.keys(nr).filter(t => !(t in br)), gone = Object.keys(br).filter(t => !(t in nr));
  const moves = Object.keys(nr).filter(t => t in br && nr[t] !== br[t]).map(t => [t, nr[t] - br[t]]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  if (added.length) parts.push(`${tlist(added.slice(0, 3))}${added.length > 3 ? ` and ${added.length - 3} more` : ""} new in the ranking`);
  if (gone.length) parts.push(`${tlist(gone.slice(0, 3))} dropped out`);
  if (moves.length) parts.push(moves.slice(0, 2).map(([t, dl]) => `${t} ${dl > 0 ? "up" : "down"} ${Math.abs(dl)}`).join(", "));
  const nd = now.dds.filter(x => !(base.dds || []).includes(x)).length, nf = now.filings.filter(x => !(base.filings || []).includes(x)).length;
  const nl = now.leads.filter(x => !(base.leads || []).includes(x)).length;
  if (nd) parts.push(plural(nd, "new deep-dive"));
  if (nf) parts.push(plural(nf, "new filing"));
  if (nl) parts.push(`${nl} newly flagged`);
  return parts.length ? `${sinceWhen(base.t)}: ${parts.join(" · ")}.` : `${sinceWhen(base.t)}: nothing new on the desk.`;
}
async function seenKey() {
  const raw = localStorage.getItem(KEY_STORE);
  return raw ? crypto.subtle.importKey("raw", b64dec(raw), {name: "AES-GCM"}, false, ["encrypt", "decrypt"]) : null;
}
async function sealSeen(obj, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({name: "AES-GCM", iv}, key, new TextEncoder().encode(JSON.stringify(obj)));
  return b64enc(iv) + "." + b64enc(ct);
}
async function openSeen(blob, key) {
  if (!blob || blob === "none") return null;
  const [iv, ct] = blob.split(".");
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name: "AES-GCM", iv: b64dec(iv)}, key, b64dec(ct))));
}
let SEEN_BUSY = false;
async function fillSince() {
  const el = $("#since .since-t"); if (!el || SEEN_BUSY) return;
  SEEN_BUSY = true;
  let base = null;
  try {
    const key = await seenKey();
    if (key) {
      // the comparison point is fixed for this session (set on its first Today view), so reloads keep the same diff
      let blob = sessionStorage.getItem(SEEN_BASE);
      if (blob == null) { blob = localStorage.getItem(SEEN_KEY) || "none"; sessionStorage.setItem(SEEN_BASE, blob); }
      try { base = await openSeen(blob, key); } catch (e) { base = null; }
      localStorage.setItem(SEEN_KEY, await sealSeen(snapNow(), key));
    }
  } catch (e) { base = null; }
  SEEN_BUSY = false;
  const cur = $("#since .since-t"); if (!cur) return;
  cur.textContent = diffLine(base);
  if (moving()) track(G.fromTo(cur, {autoAlpha: 0}, {autoAlpha: 1, duration: .24, ease: "power1.out", clearProps: "opacity,visibility"}));
}
function startHere() {
  try { if (localStorage.getItem(START_KEY)) return ""; } catch (e) { return ""; }
  const top = (SIGNALS().rows || []).map(r => ddFor(r.ticker)).find(Boolean) || (INV().deepdives || [])[0], nc = nextClose();
  const sc = (INV().scorecard || []).some(r => r.excess != null);
  return `<section class="start ent" id="start" aria-labelledby="start-h">
    <div class="start-top"><h2 id="start-h">Start here</h2><button class="start-x" type="button" aria-label="Dismiss the start here card">Got it</button></div>
    <ol class="start-l">
      <li><a href="${top ? "#dd/" + encodeURIComponent(top.id) : "#deepdives"}"><b>${top ? `Read ${esc(top.ticker)}'s deep-dive` : "Open a deep-dive"}</b><span>The summary fits on one screen. Open only the parts you need.</span>${CHEV}</a></li>
      <li><a href="#insider"><b>See what insiders filed</b><span>Congress, company insiders and large funds, each with its filing date.</span>${CHEV}</a></li>
      <li><a href="#scorecard"><b>${sc ? "Check the Scorecard" : `Check the Scorecard after ${esc(closeWord(nc))}`}</b><span>How flagged names did against SPY.</span>${CHEV}</a></li>
    </ol></section>`;
}

/* ---------- sectors: tags inferred at build time from what the desk's own notes say (never invented) ---------- */
const DESK = () => (DATA && DATA.desk) || {names: {}, sectors: {}, sector_list: []};
let SECTOR = "";
const inSector = (t, name) => ((DESK().sectors || {})[t] || []).includes(name);
function sectorBar() {
  const L = DESK().sector_list || [];
  if (!L.length) return "";
  return `<div class="secbar ent" role="group" aria-label="Filter by sector"><div class="sb-in">
    <button type="button" data-sector="" aria-pressed="${!SECTOR}">All</button>${L.map(x => `<button type="button" data-sector="${esc(x.name)}" aria-pressed="${SECTOR === x.name}">${esc(x.name)}${x.n ? `<span class="num">${x.n}</span>` : ""}</button>`).join("")}</div></div>
    <div class="secnote" id="secnote" aria-live="polite" hidden></div>`;
}
function setSector(name, animate, nav = true) {      // nav: true = Back can undo it; "replace" = edit this entry; false = from history
  name = name || "";
  const c = navCur(), p = NAV_STACK[NAV_POS - 1];
  if (nav && UNLOCKED && c && name !== SECTOR) {
    if (name && !SECTOR) navPush({sector: name, sp: true});   // filter on: a new entry, so Back undoes it
    else if (!name && nav !== "replace" && c.sp && p && p.h === c.h && !p.sector) { history.back(); return; } // filter off = step back, never a loop
    else c.sector = name;                                       // switching sectors edits the same entry
  }
  SECTOR = name;
  $$(".secbar [data-sector]").forEach(b => b.setAttribute("aria-pressed", b.dataset.sector === SECTOR));
  applySector(animate);
  spy(true);
}
function applySector(animate) {
  const note = $("#secnote"), rows = $$("#siglist .sig"), leads = $$("#s-today-leads .lead"), all = $(".showall");
  if (!rows.length && !leads.length && !note) return;
  const on = !!SECTOR, keep = el => !on || inSector(el.dataset.tk, SECTOR);
  rows.forEach(li => li.classList.toggle("fx-out", !keep(li)));
  leads.forEach(el => el.classList.toggle("fx-out", !keep(el)));
  if (all) all.hidden = on;
  if (on) rows.forEach(li => li.hidden = false);                // a filter shows every match; Show all keeps its own state
  else showAllRanking(!!all && all.getAttribute("aria-expanded") === "true", false);
  if (!note) return;
  if (!on) { note.hidden = true; note.innerHTML = ""; }
  else {
    const nr = rows.filter(keep).length, nl = leads.filter(keep).length;
    const here = new Set([...rows, ...leads].map(x => x.dataset.tk));
    const else_ = Object.keys(DESK().sectors || {}).filter(t => inSector(t, SECTOR) && !here.has(t)).sort();
    note.innerHTML = `<p><b>${esc(SECTOR)}</b>: ${nr ? `${nr} of ${rows.length} ranked name${rows.length === 1 ? "" : "s"}` : "no ranked names"}${nl ? `, ${nl} flagged` : ""}. <button type="button" class="clearsec">Show all sectors</button></p>
      ${else_.length ? `<p class="else">Elsewhere on the desk: <span class="chips">${else_.map(tickerChip).join("")}</span></p>` : ""}
      ${SECTOR === "Crypto" && (CRYPTO().items || []).length ? `<p class="else"><button type="button" class="clearsec" data-go="#crypto">Open crypto news</button></p>` : ""}`;
    note.hidden = false;
    note.querySelector(".clearsec").onclick = () => setSector("", true);
  }
  if (animate && moving()) {
    const vis = [...rows, ...leads].filter(x => !x.classList.contains("fx-out") && !x.hidden);
    track(G.fromTo([note, ...vis.slice(0, 10)].filter(x => x && !x.hidden), {autoAlpha: 0, y: 8}, {autoAlpha: 1, y: 0, duration: .22, stagger: .02, ease: "power2.out", clearProps: "transform,opacity,visibility"}));
  }
}
function openSector(name) {
  if (name === "Crypto" && (CRYPTO().items || []).length && !Object.values(DESK().sectors || {}).some(t => t.includes("Crypto"))) { go("#crypto"); return; }
  if (CUR_TAB === "today" && route().tab === "today") { if (name !== SECTOR) setSector(name, true); landOn("s-today-picks", true); return; }
  PEND_SECTOR = name; go("#today", "s-today-picks");          // the new Today entry carries the filter; Back returns to where you were
}

/* ---------- where a ticker shows up on the desk (ticker sheet and the deep-dive footer share this) ---------- */
const newsId = (di, si, ii) => `n-${di}-${si}-${ii}`, insId = (di, si, ii, note) => `i-${di}-${si}-${note ? "n" : ""}${ii}`;
function mentions(t) {
  const out = {rank: null, dd: ddFor(t), sc: (INV().scorecard || []).find(r => r.ticker === t) || null, news: [], ins: [], leads: []};
  const rows = SIGNALS().rows || [], i = rows.findIndex(r => r.ticker === t);
  if (i >= 0) out.rank = {i, r: rows[i], n: rows.length};
  (NEWS().days || []).forEach((d, di) => d.sections.forEach((s, si) => s.items.forEach((it, ii) => {
    if ((it.tickers || []).includes(t)) out.news.push({label: plain(it.headline), sub: [it.source ? plain(it.source) : "", dayLabel(d.date)].filter(Boolean).join(" · "), hash: "#news", id: newsId(di, si, ii)});
  })));
  (INSIDER().days || []).forEach((d, di) => d.sections.forEach((s, si) => {
    s.items.forEach((it, ii) => { if ((it.tickers || []).includes(t)) out.ins.push({label: plain(it.who || INS_SEC[s.key]?.[0] || "Filing"), sub: [INS_SHORT[s.key] || plain(s.label), it.filed ? "filed " + agoDay(it.filed) : ""].filter(Boolean).join(" · "), hash: "#insider", id: insId(di, si, ii)}); });
    (s.notes || []).forEach((n, ii) => { if ((n.tickers || []).includes(t)) out.ins.push({label: "Note on other filings", sub: INS_SHORT[s.key] || plain(s.label), hash: "#insider", id: insId(di, si, ii, true)}); });
  }));
  (INV().leads || []).forEach(d => d.items.forEach(it => { if (leadTicker(it) === t) out.leads.push({label: plain(it.topic), sub: "Flagged " + lowDay(d.date), hash: "#today", id: "lead-" + t}); }));
  return out;
}
const relRow = (label, sub, hash, id) => `<li><button type="button" class="relrow" data-go="${esc(hash)}"${id ? ` data-target="${esc(id)}"` : ""}><span class="rel-t">${esc(label)}</span>${sub ? `<span class="rel-s">${esc(sub)}</span>` : ""}${CHEV}</button></li>`;
const relNone = txt => `<li class="rel-none">${esc(txt)}</li>`;
function relatedHTML(t, o = {}) {
  const M = mentions(t), parts = [];
  const group = (title, body) => `<div class="relg"><h3>${esc(title)}</h3><ul class="rel">${body}</ul></div>`;
  if (M.rank) {
    const [, , w] = tierOf(M.rank.r.score);
    parts.push(group("Today's ranking", relRow(`#${M.rank.i + 1} of ${M.rank.n} · ${w} research ${M.rank.r.score}`, M.rank.r.dd_verdict ? "Verdict " + VERDICT[M.rank.r.dd_verdict][0] : "No note yet", "#today", "sig-" + t)));
  } else parts.push(group("Today's ranking", relNone("Not in today's ranking.")));
  if (!o.inReader) parts.push(group("Deep-dive", M.dd ? relRow(`${M.dd.ticker} deep-dive`, [M.dd.verdict ? VERDICT[M.dd.verdict][0] : "", dateLong(M.dd.date)].filter(Boolean).join(" · "), "#dd/" + encodeURIComponent(M.dd.id)) : relNone("No deep-dive yet.")));
  const sc = M.sc;
  parts.push(group("Scorecard", sc ? relRow(sc.excess != null ? `${pct(sc.excess)} vs SPY` : `Flagged ${dateShortD(sc.flagged)} at ${price(sc.flag_price)}`,
    sc.excess != null ? `Since ${dateShort(sc.flagged)}` : `Prices after ${nextClose().label === "today" ? "today's close" : "the close on " + longDay(nextClose().d)}`, "#scorecard", "sc-" + t) : relNone("Not on the scorecard.")));
  parts.push(group(`News${M.news.length ? " · " + M.news.length : ""}`, M.news.length ? M.news.map(x => relRow(x.label, x.sub, x.hash, x.id)).join("") : relNone("Not in the latest news.")));
  parts.push(group(`Insider${M.ins.length ? " · " + M.ins.length : ""}`, M.ins.length ? M.ins.map(x => relRow(x.label, x.sub, x.hash, x.id)).join("") : relNone("No insider filings mention it.")));
  if (!o.inReader || M.leads.length) parts.push(group("Flagged", M.leads.length ? M.leads.slice(0, 3).map(x => relRow(x.label, x.sub, x.hash, x.id)).join("") : relNone("Not flagged lately.")));
  return `<div class="related">${parts.join("")}</div>`;
}
function tickerSheet(t, fromHistory) {
  const D = DESK(), M = mentions(t), name = (M.dd && plain(M.dd.company)) || (D.names || {})[t] || "", secs = (D.sectors || {})[t] || [];
  const bg = sheet(`<div class="tks-head"><h2 id="sh-t">${esc(t)}</h2>${M.dd && M.dd.verdict ? verdictTag(M.dd.verdict, false, true) : ""}</div>
    ${name ? `<p class="desc">${esc(name)}</p>` : `<p class="desc">Where ${esc(t)} shows up on the desk.</p>`}
    ${secs.length ? `<div class="tks-secs" role="group" aria-label="Sectors">${secs.map(x => `<button type="button" class="secpill" data-sector-go="${esc(x)}">${esc(x)}</button>`).join("")}</div>` : ""}
    ${relatedHTML(t)}
    <button class="btn outline" id="close" type="button">Close</button>`, fromHistory ? null : {k: "tk", t});
  bg.querySelector("#close").onclick = () => bg.close();
  bg.addEventListener("click", async e => {
    const g = e.target.closest("[data-go]"), sp = e.target.closest("[data-sector-go]");
    if (!g && !sp) return;
    e.preventDefault();
    await bg.close();
    if (sp) openSector(sp.dataset.sectorGo); else go(g.dataset.go, g.dataset.target);
  });
}
document.addEventListener("click", e => {
  const b = e.target.closest("[data-tk-sheet]");
  if (b && !e.target.closest(".sheet")) { e.preventDefault(); tickerSheet(b.dataset.tkSheet); return; }
  const g = e.target.closest("#view [data-go]");
  if (g) { e.preventDefault(); go(g.dataset.go, g.dataset.target); }
});

/* ---------- go somewhere and land on one item (search, sheet and footer rows); Back keeps working through the hash ---------- */
let PENDING = null;
function go(hash, target) {
  if (curHash() === hash) { if (target) landOn(target, true); return; }
  PENDING = target || null;
  location.hash = hash;
}
function landOn(id, smooth) {
  const el = document.getElementById(id); if (!el) return;
  if (el.classList.contains("fx-out")) setSector("", false, "replace");
  if (el.closest(".blk[hidden]") && CUR_TAB === "crypto") { CN_FILTER = "all"; cnApply(false); }
  if (el.matches("#siglist .sig[hidden]")) showAllRanking(true, false);
  const det = el.closest("details"); if (det) det.open = true;
  jumpTo(id, false, smooth);
  if (!el.classList.contains("blk")) {
    el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1700);
  }
}

/* ---------- search: tickers, companies, sectors, headlines, filings, notes and flagged leads ---------- */
const S_KIND = {ticker: "Ticker", sector: "Sector", note: "Deep-dive", news: "News", crypto: "Crypto", insider: "Insider", lead: "Flagged"};
const CN_WORDS = {XRP: "XRP Ripple XRPL RLUSD", BTC: "BTC Bitcoin", ETH: "ETH Ethereum ether", SOL: "SOL Solana"};
function searchIndex() {
  const out = [], D = DESK(), seen = new Set(), add = e => out.push(e);
  const tk = t => {
    if (!t || seen.has(t)) return; seen.add(t);
    const nm = (ddFor(t) && plain(ddFor(t).company)) || (D.names || {})[t] || "", secs = (D.sectors || {})[t] || [];
    add({k: "ticker", label: t, sub: [nm, secs.join(", ")].filter(Boolean).join(" · "), hay: `${t} ${nm} ${secs.join(" ")}`, run: () => tickerSheet(t), tk: t});
  };
  (SIGNALS().rows || []).forEach(r => tk(r.ticker));
  (INV().deepdives || []).forEach(d => tk(d.ticker));
  (INV().scorecard || []).forEach(r => tk(r.ticker));
  (INV().leads || []).forEach(d => d.items.forEach(it => tk(leadTicker(it))));
  (INSIDER().days || []).forEach(d => d.sections.forEach(s => [...s.items, ...(s.notes || [])].forEach(it => (it.tickers || []).forEach(tk))));
  (NEWS().days || []).forEach(d => d.sections.forEach(s => s.items.forEach(it => (it.tickers || []).forEach(tk))));
  (D.sector_list || []).forEach(x => add({k: "sector", label: x.name, sub: x.n ? plural(x.n, "name") : x.name === "Crypto" ? "Crypto news" : "", hay: x.name, run: () => openSector(x.name)}));
  const CI = CRYPTO().items || [];
  if (CI.length) add({k: "crypto", label: "Crypto news", sub: `${plural(CI.length, "headline")}, XRP first`, hay: "crypto news digital assets coins XRP Ripple Bitcoin BTC Ethereum ETH Solana SOL market regulation",
    run: () => go("#crypto")});
  CI.forEach((it, i) => add({k: "crypto", label: plain(it.headline), sub: [it.source ? plain(it.source) : "", (it.assets || []).join(", "), cnWhen(it.t)].filter(Boolean).join(" · "),
    hay: `${plain(it.headline)} ${plain(it.source || "")} ${(it.assets || []).map(a => CN_WORDS[a] || a).join(" ")} crypto`, run: () => go("#crypto", cnId(i))}));
  (INV().deepdives || []).forEach(d => add({k: "note", label: `${d.ticker} deep-dive`, sub: [plain(d.company || ""), d.verdict ? VERDICT[d.verdict][0] : ""].filter(Boolean).join(" · "),
    hay: `${d.ticker} ${plain(d.company || "")} deep-dive note ${d.sector || ""}`, run: () => go("#dd/" + encodeURIComponent(d.id))}));
  (NEWS().days || []).forEach((d, di) => d.sections.forEach((s, si) => s.items.forEach((it, ii) => add({k: "news", label: plain(it.headline), sub: [it.source ? plain(it.source) : "", dayLabel(d.date)].filter(Boolean).join(" · "),
    hay: `${plain(it.headline)} ${plain(it.source || "")} ${(it.tickers || []).join(" ")}`, run: () => go("#news", newsId(di, si, ii))}))));
  (INSIDER().days || []).forEach((d, di) => d.sections.forEach((s, si) => s.items.forEach((it, ii) => add({k: "insider", label: plain(it.who || INS_SEC[s.key]?.[0] || "Filing"),
    sub: [INS_SHORT[s.key] || plain(s.label), (it.tickers || []).slice(0, 4).join(", ")].filter(Boolean).join(" · "),
    hay: `${plain(it.who || "")} ${(it.tickers || []).join(" ")} ${INS_SHORT[s.key] || ""} ${plain(it.text || "").slice(0, 240)}`, run: () => go("#insider", insId(di, si, ii))}))));
  const firstLead = {};
  (INV().leads || []).forEach(d => d.items.forEach(it => {
    const t = leadTicker(it), id = t && !firstLead[t] ? (firstLead[t] = "lead-" + t) : "s-today-leads";
    add({k: "lead", label: plain(it.topic), sub: "Flagged " + lowDay(d.date), hay: `${plain(it.topic)} ${plain(it.what || "")}`, run: () => go("#today", id)});
  }));
  out.forEach(e => e.low = e.hay.toLowerCase());
  return out;
}
const S_ORDER = {ticker: 0, sector: 1, note: 2, news: 3, crypto: 3, insider: 4, lead: 5};
function searchFind(q) {
  q = q.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/), re = new RegExp("(?:^|[^a-z0-9])" + words[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return (SEARCH_IX || []).map(e => {
    if (!words.every(w => e.low.includes(w))) return null;
    let sc = 10;
    if (e.k === "ticker" && e.label.toLowerCase() === q) sc = 100;
    else if (e.label.toLowerCase().startsWith(q)) sc = 70;
    else if (re.test(e.low)) sc = 40;
    return {e, sc};
  }).filter(Boolean).sort((a, b) => b.sc - a.sc || S_ORDER[a.e.k] - S_ORDER[b.e.k]).slice(0, 8).map(x => x.e);
}
let SEARCH_IX = null, SEARCH_RES = [], SEARCH_SEL = -1, SEARCH_OPEN = false, SEARCH_PREV = null;
function hl(label, q) {
  const i = q ? label.toLowerCase().indexOf(q.trim().toLowerCase()) : -1;
  return i < 0 || !q.trim() ? esc(label) : esc(label.slice(0, i)) + "<mark>" + esc(label.slice(i, i + q.trim().length)) + "</mark>" + esc(label.slice(i + q.trim().length));
}
function searchPaint() {
  const q = $("#sq").value, list = $("#sr-list"), hint = $("#sr-hint");
  SEARCH_RES = searchFind(q); SEARCH_SEL = SEARCH_RES.length ? 0 : -1;
  if (!q.trim()) {
    const top = (SIGNALS().rows || []).slice(0, 3).map(r => r.ticker), secs = DESK().sector_list || [];
    SEARCH_RES = [...top.map(t => SEARCH_IX.find(e => e.k === "ticker" && e.tk === t)).filter(Boolean)];
    SEARCH_SEL = -1;
    hint.innerHTML = `Tickers, companies, sectors, headlines, filings and notes.${secs.length ? `<span class="sr-secs">${secs.map(x => `<button type="button" class="secpill" data-sector-go="${esc(x.name)}">${esc(x.name)}</button>`).join("")}</span>` : ""}`;
    hint.hidden = false;
  } else if (!SEARCH_RES.length) {
    const ex = (SIGNALS().rows || [])[0], sx = (DESK().sector_list || [])[0];
    hint.innerHTML = `No matches for “${esc(q.trim())}”.${ex || sx ? ` Try ${ex ? `a ticker such as ${esc(ex.ticker)}` : ""}${ex && sx ? ", or " : ""}${sx ? `a sector such as ${esc(sx.name)}` : ""}.` : ""}`;
    hint.hidden = false;
  } else hint.hidden = true;
  list.innerHTML = SEARCH_RES.map((e, i) => `<li role="option" id="sro-${i}" aria-selected="${i === SEARCH_SEL}" data-i="${i}">
    <span class="sro-main"><span class="sro-t">${hl(e.label, q)}</span>${e.sub ? `<span class="sro-s">${esc(e.sub)}</span>` : ""}</span><span class="sro-k">${S_KIND[e.k]}</span></li>`).join("");
  if (!q.trim() && SEARCH_RES.length) list.insertAdjacentHTML("afterbegin", `<li class="sr-cap" role="presentation">Top of today's ranking</li>`);
  $("#sq").setAttribute("aria-activedescendant", SEARCH_SEL >= 0 ? "sro-" + SEARCH_SEL : "");
}
function searchSel(i) {
  if (!SEARCH_RES.length) return;
  SEARCH_SEL = (i + SEARCH_RES.length) % SEARCH_RES.length;
  $$("#sr-list [role=option]").forEach(li => li.setAttribute("aria-selected", +li.dataset.i === SEARCH_SEL));
  const li = $("#sro-" + SEARCH_SEL); if (li) li.scrollIntoView({block: "nearest"});
  $("#sq").setAttribute("aria-activedescendant", "sro-" + SEARCH_SEL);
}
async function searchPick(i) {
  const e = SEARCH_RES[i]; if (!e) return;
  await closeSearch(false);
  e.run();
}
function openSearch() {
  if (!UNLOCKED || SEARCH_OPEN) return;
  if (MENU_OPEN) closeMenu({instant: true, focus: false});
  SEARCH_OPEN = true; SEARCH_PREV = document.activeElement;
  SEARCH_IX = searchIndex();
  const root = $("#search"), panel = root.querySelector(".srch-panel"), bg = root.querySelector(".srch-bg");
  root.hidden = false; setInert(true); $("#searchbtn").setAttribute("aria-expanded", "true");
  $("#sq").value = ""; searchPaint();
  if (moving()) {
    G.killTweensOf([panel, bg]);
    G.fromTo(bg, {opacity: 0}, {opacity: 1, duration: .18, ease: "power1.out"});
    G.fromTo(panel, {opacity: 0, y: -8}, {opacity: 1, y: 0, duration: .2, ease: "power2.out", clearProps: "transform,opacity"});
  }
  $("#sq").focus();
}
function closeSearch(restoreFocus = true) {
  if (!SEARCH_OPEN) return Promise.resolve();
  SEARCH_OPEN = false;
  const root = $("#search"), panel = root.querySelector(".srch-panel"), bg = root.querySelector(".srch-bg");
  setInert(false); $("#searchbtn").setAttribute("aria-expanded", "false");
  return new Promise(res => {
    const done = () => { root.hidden = true; if (G) G.set([panel, bg], {clearProps: "all"}); if (restoreFocus && SEARCH_PREV && SEARCH_PREV.focus) SEARCH_PREV.focus({preventScroll: true}); res(); };
    if (!moving()) return done();
    G.to(panel, {opacity: 0, y: -6, duration: .14, ease: "power1.in"});
    G.to(bg, {opacity: 0, duration: .16, ease: "power1.in", onComplete: done});
  });
}
(function bindSearch() {
  const root = $("#search"), q = $("#sq");
  if (!root) return;
  q.addEventListener("input", searchPaint);
  q.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") { e.preventDefault(); searchSel(SEARCH_SEL + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); searchSel(SEARCH_SEL - 1); }
    else if (e.key === "Enter") { e.preventDefault(); if (SEARCH_SEL >= 0) searchPick(SEARCH_SEL); else if (SEARCH_RES.length === 1) searchPick(0); }
    else if (e.key === "Escape") { e.preventDefault(); closeSearch(); }
  });
  root.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.preventDefault(); closeSearch(); return; }
    if (e.key === "Tab") {
      const f = focusables(root.querySelector(".srch-panel")); if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  });
  root.addEventListener("click", async e => {
    if (e.target.closest("[data-sclose]")) { e.preventDefault(); closeSearch(); return; }
    const sp = e.target.closest("[data-sector-go]");
    if (sp) { e.preventDefault(); await closeSearch(false); openSector(sp.dataset.sectorGo); return; }
    const li = e.target.closest("[role=option]"); if (li) searchPick(+li.dataset.i);
  });
  $("#searchbtn").onclick = () => SEARCH_OPEN ? closeSearch() : openSearch();
  document.addEventListener("keydown", e => {
    if (e.key === "/" && UNLOCKED && !SEARCH_OPEN && !/^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || "") && !document.querySelector(".sheet-bg")) { e.preventDefault(); openSearch(); }
  });
})();

/* ---------- Deep-dives: list + reader ---------- */
function ddRow(d) {
  return `<a class="ddrow ent" href="#dd/${encodeURIComponent(d.id)}">
    <span class="dd-main"><span class="dd-tk">${esc(d.ticker)}</span><span class="dd-co">${esc(plain(d.company || d.title || ""))}</span>
    <span class="dd-meta">${esc(dateLong(d.date))}${d.status && d.status !== "final" ? " · " + esc(d.status) : ""}</span></span>
    ${verdictTag(d.verdict)}${CHEV}</a>`;
}
function deepdives() {
  const I = INV(), list = I.deepdives || [], q = I.queue || [];
  const notes = list.length ? `<div class="ddlist">${list.map(ddRow).join("")}</div>`
    : `<div class="empty ent"><b>No notes yet.</b>The weekly run turns 1 to 3 of the week's leads into full notes, with an upside case, a bear case and a verdict.</div>`;
  const queue = q.length ? `<ul class="ledger queue ent">${q.map(x => `<li><span class="k"><b>${esc(x.ticker)}</b>${x.source ? " · " + esc(plain(x.source)) : ""}${x.note ? `<small>${esc(plain(x.note))}</small>` : ""}</span><span class="v">${x.flagged ? "Flagged " + esc(dateShort(x.flagged)) : ""}</span></li>`).join("")}</ul>`
    : `<p class="quiet ent">The queue is empty.</p>`;
  return `<h1 class="page-title ent">Deep-dives</h1><p class="page-sub ent">Written research notes. Each ends in study, watch or pass.</p><div class="jb-slot"></div>
    ${blk("deepdives", "Notes", "Newest first. Tap one for the summary.", notes, {count: list.length || null})}
    ${blk("deepdives", "Waiting for a note", "Leads queued for the next weekly write-up.", queue, {chip: "Queue", id: "queue", count: q.length || null})}${notAdvice}`;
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
  // summary card first (ticker, company, verdict, one-line thesis, upside and bear in brief); the numbered parts stay closed
  const thesis = d.verdict_line ? md(String(d.verdict_line).replace(/^\s*verdict:\s*\w+\s*[.:;-]\s*/i, "")) : vd ? esc(vd[1]) : "The note is still being written.";
  const parts = d.sections.filter(s => s.blocks.length);
  const summary = `<div class="dsum ent">
      <div class="dsum-top"><h1>${esc(d.ticker)}</h1>${verdictTag(d.verdict, false, true)}</div>
      <p class="note-co">${esc(plain(d.company || ""))}</p>
      <p class="note-meta">${esc(dateLong(d.date))}${d.status ? " · " + esc(d.status[0].toUpperCase() + d.status.slice(1)) : ""}</p>
      <div class="thesis"><span class="lbl">Thesis</span>${expand(thesis, "", {lines: 3, more: "Read more"})}</div>
      <div class="dsum-cases">
        <div class="dcase"><h2>Upside</h2>${d.upside ? expand(md(d.upside), "", {lines: 3, more: "Read more"}) : `<p>Not written yet.</p>`}</div>
        <div class="dcase"><h2>Bear case</h2>${d.bear ? expand(md(d.bear), "", {lines: 3, more: "Read more"}) : `<p>Not written yet.</p>`}</div>
      </div></div>`;
  const partsHTML = parts.length ? `<div class="parts-bar"><button class="openall" type="button" aria-expanded="false">Open all</button></div>
    <div class="partcue" aria-hidden="true"><span hidden></span></div>
    <div class="parts">${parts.map((s, i) => `<div class="part" data-n="${i + 1}" data-t="${esc(plain(s.title))}"><button class="part-h" type="button" aria-expanded="false" aria-controls="part-${i}">
      <span class="num">${s.n != null ? s.n : i + 1}</span><span class="part-t">${esc(plain(s.title))}</span>${CHEV}</button>
      <div class="part-b nsec" id="part-${i}" role="region" aria-label="${esc(plain(s.title))}" hidden>${secHTML(s)}
        <p class="part-end"><button type="button" class="tosum" data-jump="s-dd-summary">Back to summary</button><span class="num">Part ${i + 1} of ${parts.length}</span></p></div></div>`).join("")}</div>`
    : `<p class="quiet">No further notes.</p>`;
  const cited = (d.cited || []).filter(c => !srcs.some(x => plain(x.label || "").toLowerCase() === c.toLowerCase()));
  const srcBody = `${srcs.length ? `<ul class="srclist">${srcs.map(x => srcCard(x.u, x.url, x.label)).join("")}</ul>` : ""}
    ${cited.length ? `<h3 class="cited-h">Also named in the note</h3><ul class="cited">${cited.map(c => `<li>${esc(plain(c))}</li>`).join("")}</ul>` : ""}`;
  return `${back}
  <article class="note">
    ${blk("dd", "Summary", "", summary, {bare: true})}<div class="jb-slot"></div>
    ${blk("dd", "Full note", `${parts.length} part${parts.length === 1 ? "" : "s"}, closed. Open only what you need.`, partsHTML, {id: "full"})}
    ${srcs.length || cited.length ? blk("dd", "Sources", `Every filing, release and article the note cites.${srcs.length ? " Links open in a new tab." : ""}`, srcBody, {count: srcs.length + cited.length}) : ""}
    ${blk("dd", "Related on the desk", `Where ${esc(d.ticker)} shows up elsewhere in the app.`, relatedHTML(d.ticker, {inReader: true}), {id: "related", chip: "Related"})}
  </article>${notAdvice}`;
}
function bindReader() {
  const all = $(".openall"), heads = $$(".part-h");
  const setPart = (h, open) => {
    h.setAttribute("aria-expanded", open);
    const b = document.getElementById(h.getAttribute("aria-controls")); if (!b) return;
    const was = !b.hidden; b.hidden = !open;
    if (open && !was && moving()) track(G.fromTo(b, {autoAlpha: 0, y: 8}, {autoAlpha: 1, y: 0, duration: .26, ease: "power2.out", clearProps: "transform,opacity,visibility"}));
  };
  const sync = () => { if (!all) return; const n = heads.filter(h => h.getAttribute("aria-expanded") === "true").length;
    all.setAttribute("aria-expanded", n === heads.length); all.textContent = n === heads.length ? "Close all" : "Open all"; };
  heads.forEach(h => h.onclick = () => { setPart(h, h.getAttribute("aria-expanded") !== "true"); sync(); partCue(); });
  if (all) all.onclick = () => { const open = all.getAttribute("aria-expanded") !== "true"; heads.forEach(h => setPart(h, open)); sync(); partCue(); };
}
/* "Part 6 of 12" pinned under the chips while reading an open part (opacity only) */
function partCue() {
  const cue = $(".partcue span"); if (!cue) return;
  const parts = $$(".part"), line = $(".top").getBoundingClientRect().bottom + (ORIENT.bar ? ORIENT.bar.offsetHeight : 0) + 48;
  let cur = null;
  for (const p of parts) if (p.getBoundingClientRect().top <= line) cur = p;
  const open = cur && cur.querySelector(".part-h").getAttribute("aria-expanded") === "true" && cur.getBoundingClientRect().bottom > line + 40;
  if (!open) { cue.hidden = true; return; }
  const txt = `Part ${cur.dataset.n} of ${parts.length} · ${cur.dataset.t}`;
  if (cue.textContent !== txt) cue.textContent = txt;
  cue.hidden = false;
}

/* ---------- Scorecard: each flagged pick vs SPY since its flag date ---------- */
function scoreChart(rows) {
  const rs = rows.filter(r => r.excess != null);
  if (!rs.length) return "";
  const W = Math.round(chartWidth()) - 8, RH = 34, T = 8, H = T + rs.length * RH + 22, LBL = 64, VAL = 64;
  const m = Math.max(1, ...rs.map(r => Math.abs(r.excess))), plotW = W - LBL - VAL, x0 = LBL + plotW / 2, sc = (plotW / 2) / m;
  const bars = rs.map((r, i) => {
    const y = T + i * RH, w = Math.max(2, Math.abs(r.excess) * sc), x = r.excess >= 0 ? x0 : x0 - w, cls = xsTier(r.excess);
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
    ro.innerHTML = `<b>${esc(r.ticker)}</b> <span class="${pctCls(r.ret)}">${pct(r.ret)}</span>, SPY <span class="${pctCls(r.spy_ret)}">${pct(r.spy_ret)}</span> since ${esc(dateShort(r.flagged))}. <span class="xs ${xsTier(r.excess)}">${pct(r.excess)}</span> vs SPY.`;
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
function firstPricesLine(rows) {
  const nc = nextClose(), names = rows.map(r => r.ticker).slice(0, 4);
  const when = nc.label === "today" ? "First prices land today after the close." : `First prices land ${longDay(nc.d)} after the close.`;
  return `${esc(when)} Then you'll see whether ${esc(tlist(names))}${rows.length > 4 ? " and the rest" : ""} ${names.length === 1 ? "is" : "are"} ahead of SPY.`;
}
function scorecard() {
  const rows = INV().scorecard || [];
  const head = `<h1 class="page-title ent">Scorecard</h1><p class="page-sub ent">Every flagged name against SPY since the day it was flagged. Wins and losses alike.</p><div class="jb-slot"></div>`;
  const ex = rows.filter(r => r.excess != null), ahead = ex.filter(r => r.excess > 0).length;
  const avg = ex.length ? ex.reduce((a, r) => a + r.excess, 0) / ex.length : null;
  const dds = new Set((INV().deepdives || []).map(d => d.id));
  const asOf = rows.map(r => r.current_date).filter(Boolean).sort().pop();
  const xs = v => `<span class="xs ${xsTier(v)}">${v != null ? METER(v >= 1 ? 3 : v <= -1 ? 1 : 2) : ""}${pct(v)}</span>`;
  const summary = rows.length ? `<ul class="ledger ent">
      <li><span class="k">Names scored</span><span class="v num">${rows.length}</span></li>
      <li><span class="k">Ahead of SPY</span><span class="v"><span class="num">${ex.length ? `${ahead} of ${ex.length}` : "—"}</span></span></li>
      <li><span class="k">Average vs SPY</span><span class="v num">${avg != null ? xs(avg) : "—"}</span></li>
    </ul>${ex.length ? "" : `<p class="hook ent">${firstPricesLine(rows)}</p>`}`
    : `<div class="empty ent"><b>No names scored yet.</b>A name lands here the day a note flags it, priced against SPY from that day. The honest baseline is SPY and doing nothing.</div>`;
  const legend = `<ul class="tlegend ent" aria-label="Colour key"><li class="tc-strong">${METER(3)}<b>Ahead</b><span class="num">by 1 pt or more</span></li>
    <li class="tc-mixed">${METER(2)}<b>Even</b><span class="num">within 1 pt</span></li><li class="tc-weak">${METER(1)}<b>Behind</b><span class="num">by 1 pt or more</span></li></ul>`;
  const chart = ex.length ? legend + scoreChart(rows) : "";
  const table = rows.length ? `<div class="stable-wrap ent"><table class="stable">
      <caption class="sr">Each name vs SPY since its flag date</caption>
      <thead><tr><th scope="col">Ticker</th><th scope="col" class="r">Return</th><th scope="col" class="r">SPY</th><th scope="col" class="r">vs SPY</th></tr></thead>
      <tbody>${rows.map(r => {
        const link = r.dd && dds.has(r.dd);
        return `<tr id="sc-${esc(r.ticker)}"${link ? ` class="go" data-dd="${esc(r.dd)}"` : ""}>
          <th scope="row">${link ? `<a href="#dd/${encodeURIComponent(r.dd)}">${esc(r.ticker)}</a>` : esc(r.ticker)}<small>${esc(dateShort(r.flagged))}${r.verdict ? " · " + VERDICT[r.verdict][0] : ""}</small></th>
          <td class="r num"><span class="${pctCls(r.ret)}">${pct(r.ret)}</span><small>${r.current_price != null ? `${price(r.flag_price)} → ${price(r.current_price)}` : `from ${price(r.flag_price)}`}</small></td>
          <td class="r num"><span class="${pctCls(r.spy_ret)}">${pct(r.spy_ret)}</span></td>
          <td class="r num"><b>${xs(r.excess)}</b></td></tr>`;
      }).join("")}</tbody></table></div>
    <p class="quiet ent">${asOf ? `Prices as of ${esc(dateLong(asOf))}. ` : ""}Returns are price only, from the flag-day close.</p>` : `<p class="quiet ent">Nothing to list yet.</p>`;
  return `${head}
    ${blk("scorecard", "So far", "How the flagged names compare with SPY, in one glance.", summary, {id: "summary"})}
    ${chart ? blk("scorecard", "Against SPY", "Each bar is a name's return minus SPY's, since its flag date.", chart, {id: "chart"}) : ""}
    ${blk("scorecard", "Every name", "Prices, returns and the gap to SPY, row by row.", table, {id: "table", count: rows.length || null})}${notAdvice}`;
}

/* ---------- Watchlist: sources to read (not a feed, not signals) ---------- */
function wlList() {
  const W = INV().watchlist || {groups: []};
  const groups = W.groups.map(g => ({g, acc: g.accounts.filter(a => WL_FILTER === "all" || a.core)})).filter(x => x.acc.length);
  if (!groups.length) return `<div class="empty"><b>No sources listed.</b>The watchlist file is empty.</div>`;
  return groups.map(({g, acc}) => {
    const m = String(g.title || g.id).match(/^([^(]+)(?:\((.*)\))?/) || [];
    const title = plain((m[1] || g.id).trim()), note = m[2] ? plain(m[2]).replace(/^./, c => c.toUpperCase()) + "." : `${acc.length} public account${acc.length === 1 ? "" : "s"} in this group.`;
    return blk("watchlist", title, esc(note), `<ul class="wl">${acc.map(a => `<li><a href="https://x.com/${encodeURIComponent(a.handle)}" target="_blank" rel="noopener noreferrer">
        <span class="w-main"><span class="w-name">${esc(plain(a.name || a.handle))}${a.core ? `<span class="core">Daily</span>` : ""}</span>
        <span class="w-h">@${esc(a.handle)}</span>${a.why ? `<span class="w-why">${esc(plain(a.why))}</span>` : ""}</span>${OUT_ICO}</a></li>`).join("")}</ul>`, {id: slug(g.id || title), count: acc.length});
  }).join("");
}
function watchlist() {
  const W = INV().watchlist || {groups: []}, n = W.n_accounts || 0, core = W.n_core || 0;
  return `<h1 class="page-title ent">Watchlist</h1>
    <p class="page-sub ent">${n} public accounts to read${W.verified_on ? `, checked ${esc(dateShort(W.verified_on))}` : ""}. <b>Daily</b> marks the ${core} read every weekday morning.</p>
    <div class="seg ent" role="group" aria-label="Show"><span class="thumb" aria-hidden="true"></span>
      <button type="button" data-f="all" aria-pressed="${WL_FILTER === "all"}">All ${n}</button><button type="button" data-f="core" aria-pressed="${WL_FILTER === "core"}">Daily scan ${core}</button></div>
    <div class="jb-slot"></div><div id="wlist">${wlList()}</div>`;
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
    if (!moving()) { list.innerHTML = wlList(); orient(); return; }
    G.killTweensOf(list);
    track(G.to(list, {autoAlpha: 0, duration: .1, ease: "power1.in", onComplete: () => {
      list.innerHTML = wlList(); orient(false);
      track(G.fromTo(list, {autoAlpha: 0, scale: .97, transformOrigin: "50% 0%"}, {autoAlpha: 1, scale: 1, duration: .24, ease: "power2.out", clearProps: "transform,opacity,visibility"}));
    }}));
  });
}
window.addEventListener("resize", () => { if (CUR_TAB === "watchlist") placeThumb(false); });

/* ---------- ticker chips: link to the newest deep-dive, else the scorecard, else just a label ---------- */
const ddFor = t => (INV().deepdives || []).find(d => d.ticker === t) || null;   // list is newest first
function tickerChip(t) {                                       // the note if there is one, else a sheet of every mention
  const d = ddFor(t);
  if (d) return `<a class="chip" href="#dd/${encodeURIComponent(d.id)}" aria-label="${esc(t)}: open the deep-dive">${esc(t)}</a>`;
  return `<button type="button" class="chip tkb" data-tk-sheet="${esc(t)}" aria-label="${esc(t)}: where it shows up on the desk">${esc(t)}</button>`;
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
function newsItem(it, label, id, o = {}) {                     // o.meta: extra trusted HTML for the metadata row (time, tag)
  const url = newsUrl(it.url), m = url ? mediaOf(it.url, url) : {}, src = it.source ? plain(it.source) : m.site || (url ? hostOf(url) : "");
  const vid = m.kind === "video" && httpsOnly(m.img), mono = monoOf(src, url);
  const head = url ? `<a class="nh stretch" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(plain(it.headline))}<span class="sr"> (opens in a new tab${vid ? ", video" : ""})</span></a>`
    : `<span class="nh">${esc(plain(it.headline))}</span>`;
  const meta = [src ? `<span class="news-src">${esc(src)}</span>` : "", label ? `<span>${esc(plain(label))}</span>` : "", o.meta || ""].filter(Boolean).join('<span aria-hidden="true"> · </span>') + (o.tag || "");
  // card hierarchy: bold headline, a two-line summary with "More", then one metadata row (source, time, tickers)
  return `<article class="news ent${url ? " card" : ""}${vid ? " video" : ""}"${id ? ` id="${esc(id)}"` : ""}>
    ${vid ? thumbHTML(m, mono, "t-wide") : ""}
    <div class="nc-row"><div class="nc-body"><h3>${head}</h3>${it.why ? expand(md(it.why), "", {cls: "news-why"}) : ""}</div>${url && !vid ? thumbHTML(m, mono, "t-sq") : ""}</div>
    ${meta || (it.tickers || []).length ? `<div class="news-meta">${meta ? `<p class="nc-meta">${meta}</p>` : ""}${(it.tickers || []).length ? `<span class="chips">${it.tickers.map(tickerChip).join("")}</span>` : ""}</div>` : ""}
  </article>`;
}
// the briefing file is organised by time block only (no themes), so sections are the honest time blocks
function briefName(label) {
  const m = /(\d{1,2}):(\d{2})/.exec(label || ""), h = m ? +m[1] : null;
  return h == null ? "Briefing" : h < 11 ? "Morning briefing" : h < 16 ? "Midday briefing" : "Evening briefing";
}
function news() {
  const days = NEWS().days || [];
  const head = `<h1 class="page-title ent">News</h1><p class="page-sub ent">Markets, policy and world news, briefed weekdays around 7 AM and noon Pacific.</p><div class="jb-slot"></div>`;
  if (!days.length) return `${head}${blk("news", "Latest briefing", "The first one lands on a weekday morning.", `<div class="empty ent"><b>No briefing yet.</b>Check back after 7 AM Pacific.</div>`, {id: "latest"})}${notAdvice}`;
  return head + days.map((d, di) => d.sections.map((s, si) => {
    const name = briefName(s.label), day = dayLabel(d.date, {weekday: "long"}), n = s.items.length;
    const title = di === 0 ? name : `${day}, ${name[0].toLowerCase() + name.slice(1)}`;
    const sub = `${esc(day)}${s.label ? `, ${esc(plain(s.label))}` : ""}. ${n} stor${n === 1 ? "y" : "ies"}, each with why it matters.`;
    return blk("news", title, sub, `<div class="newslist">${s.items.map((it, ii) => newsItem(it, s.label, newsId(di, si, ii))).join("")}</div>`,
      {id: `${d.date}-${si}`, chip: di === 0 ? name.replace(" briefing", "") : `${day.slice(0, 3)} ${name.split(" ")[0].toLowerCase()}`, count: n});
  }).join("")).join("") + notAdvice;
}
/* ---------- Crypto: public crypto headlines from the last three days, XRP first (the main holding), then Bitcoin,
   Ethereum, Solana, market and regulation. Each item sits in exactly one section (the build picks it). The asset chips
   filter this screen only; Today's sector filter is untouched. Research reading, no calls to act. ---------- */
const CRYPTO = () => (DATA && DATA.crypto_news) || {items: []};
const CN_SEC = [
  ["xrp", "XRP and Ripple", "XRP", "Ripple, the XRP Ledger, RLUSD, and XRP regulation and ETF news. Your main holding."],
  ["btc", "Bitcoin", "BTC", "Bitcoin price, flows and treasury news."],
  ["eth", "Ethereum", "ETH", "Ethereum and ether news."],
  ["sol", "Solana", "SOL", "Solana network and token news."],
  ["market", "Market and regulation", "Market", "Broader crypto markets, policy and the rules."],
];
let CN_FILTER = "all";
const cnId = i => `cn-${i}`;
const cnSecOf = it => CN_SEC.some(s => s[0] === it.sec) ? it.sec : "market";
function cnWhen(t) {                                              // clock time today, else the short date and time
  const d = deskDay(t), today = deskDay(new Date());
  if (d === today) return (Date.now() - new Date(t) < 3 * 3600000) ? ago(t) : timeOf(t);
  return `${d === shiftDay(today, -1) ? "Yesterday" : shortDate(t)}, ${timeOf(t)}`;
}
function cnItem(it, i) {                                         // the News card, with the time and a quiet holding tag
  return newsItem({...it, tickers: []}, "", cnId(i), {meta: `<time class="cn-t num" datetime="${esc(it.t)}">${esc(cnWhen(it.t))}</time>`,
    tag: it.holding ? ` <span class="cn-hold">Your holding</span>` : ""});
}
function cnSecBody(list) {                                       // calm day blocks inside a section, only when it spans days
  const days = new Set(list.map(x => deskDay(x.it.t)));
  let last = null;
  return `<div class="newslist">${list.map(x => {
    const d = deskDay(x.it.t), h = days.size > 1 && d !== last ? `<p class="news-time cn-day">${esc(dayLabel(d, {weekday: "long"}))}</p>` : "";
    last = d;
    return h + cnItem(x.it, x.i);
  }).join("")}</div>`;
}
function cnGroups() {
  const items = CRYPTO().items || [], g = {};
  items.forEach((it, i) => (g[cnSecOf(it)] = g[cnSecOf(it)] || []).push({it, i}));
  return g;
}
function cnFilterBar(g) {                                        // a segmented filter (the sticky row below is for jumping)
  const secs = CN_SEC.filter(s => (g[s[0]] || []).length);
  if (secs.length < 2) return "";
  return `<div class="seg cnseg ent" role="group" aria-label="Show news about"><span class="thumb" aria-hidden="true"></span>
    <button type="button" data-cn="all" aria-pressed="${CN_FILTER === "all"}">All</button>${secs.map(s =>
    `<button type="button" data-cn="${s[0]}" aria-pressed="${CN_FILTER === s[0]}" aria-label="${esc(s[1])}">${esc(s[2])}</button>`).join("")}</div>`;
}
function cnThumb(animate) {
  const seg = $("#view .cnseg"); if (!seg) return;
  const btn = seg.querySelector(`[data-cn="${CN_FILTER}"]`), th = seg.querySelector(".thumb"); if (!btn) return;
  th.style.width = btn.offsetWidth + "px";
  if (animate && moving()) track(G.to(th, {x: btn.offsetLeft, duration: .34, ease: "power3.out"}));
  else if (G) G.set(th, {x: btn.offsetLeft}); else th.style.transform = `translateX(${btn.offsetLeft}px)`;
}
window.addEventListener("resize", () => { if (CUR_TAB === "crypto") cnThumb(false); });
function cryptoView() {
  const C = CRYPTO(), items = C.items || [], g = cnGroups();
  if (CN_FILTER !== "all" && !(g[CN_FILTER] || []).length) CN_FILTER = "all";
  const newest = items.reduce((a, it) => !a || it.t > a ? it.t : a, null);
  const head = `<h1 class="page-title ent">Crypto</h1><p class="page-sub ent">Digital-asset news from the last three days, with XRP first.${newest ? ` Latest ${esc(ago(newest))}.` : ""}</p>`;
  if (!items.length) return `${head}${blk("crypto", "Crypto news", "Public crypto headlines, refreshed with each desk update.",
    `<div class="empty ent"><b>No crypto headlines right now.</b>The feeds are checked again with the next update.</div>`, {id: "empty"})}${notAdvice}`;
  return head + cnFilterBar(g) + `<div class="jb-slot"></div>` + CN_SEC.filter(s => (g[s[0]] || []).length).map(([k, title, chip, sub]) =>
    blk("crypto", title, esc(sub), cnSecBody(g[k]), {id: k, chip, count: g[k].length, hidden: CN_FILTER !== "all" && CN_FILTER !== k})).join("") + notAdvice;
}
function cnApply(animate) {
  const secs = $$("#view .blk[id^='s-crypto-']");
  $$("#view [data-cn]").forEach(b => b.setAttribute("aria-pressed", b.dataset.cn === CN_FILTER));
  cnThumb(animate);
  const swap = () => {
    secs.forEach(s => s.hidden = CN_FILTER !== "all" && s.id !== "s-crypto-" + CN_FILTER);
    orient(false);
  };
  if (!animate || !moving()) { swap(); return; }
  const list = secs.filter(s => !s.hidden);
  G.killTweensOf(secs);
  track(G.to(list, {autoAlpha: 0, duration: .1, ease: "power1.in", onComplete: () => {
    G.set(list, {clearProps: "opacity,visibility"});
    swap();
    const shown = secs.filter(s => !s.hidden);
    track(G.fromTo(shown, {autoAlpha: 0, y: 12}, {autoAlpha: 1, y: 0, duration: .26, ease: "power2.out", clearProps: "transform,opacity,visibility"}));
  }}));
}
function bindCrypto() {
  cnThumb(false);
  $$("#view [data-cn]").forEach(b => b.onclick = () => {
    const f = b.dataset.cn === CN_FILTER && b.dataset.cn !== "all" ? "all" : b.dataset.cn;
    if (f === CN_FILTER) return;
    CN_FILTER = f;
    const y = $("#view .cnseg"), top = y ? y.getBoundingClientRect().top + scrollY - 70 : 0;
    cnApply(true);
    if (scrollY > top) scrollTo(0, Math.max(0, top));             // keep the chips in view after the list changes
  });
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
function insItem(it, id) {
  const tk = it.tickers || [], links = insLinks(it.links);
  const note = it.lag_note ? plain(it.lag_note).replace(/^\((.*)\)$/, "$1") : it.lag_inherited ? "for this quarter's filings" : "";
  const filed = it.filed ? `<p class="ins-filed num">Filed ${esc(dateShortD(it.filed))}, ${agoDay(it.filed)}</p>` : "";
  const lag = it.lag ? `<p class="ins-lag"><span class="lbl">Filing lag</span><span class="lv">${esc(plain(it.lag))}</span>${note ? ` <span class="ln">${esc(note)}</span>` : ""}</p>` : "";
  return `<article class="ins ent"${id ? ` id="${esc(id)}"` : ""}>
    <div class="ins-top">${it.who ? `<h3>${esc(plain(it.who))}</h3>` : "<span></span>"}${it.unverified ? `<span class="unv">Unverified</span>` : ""}</div>
    ${it.text ? expand(md(it.text), "", {lines: 3, cls: "ins-text"}) : ""}${filed}${lag}
    <div class="ins-meta"><span class="ins-src">${links || `<span class="src-txt">No source link</span>`}</span>${tk.length ? `<span class="chips">${tk.map(tickerChip).join("")}</span>` : ""}</div>
  </article>`;
}
function insNote(n, id) {
  const tk = n.tickers || [];
  return `<div class="ins-note ent"${id ? ` id="${esc(id)}"` : ""}>${n.unverified ? `<span class="unv">Unverified</span>` : ""}${expand(md(n.text), "", {lines: 2})}${tk.length ? `<span class="chips">${tk.map(tickerChip).join("")}</span>` : ""}</div>`;
}
// plain section names for the three filing types; the builder's own label is kept as a fallback
const INS_SEC = {congress: ["Congress", "Trades members of Congress reported."], form4: ["Company insiders", "Executives and directors adding shares in the open market."],
  "13f": ["Funds", "Quarterly position reports from large funds."]};
const INS_TERM = {form4: "Form 4", "13f": "13F"};
function insider() {
  const days = INSIDER().days || [], d0 = days[0];
  const head = `<h1 class="page-title ent">Insider</h1><p class="page-sub ent">Public filings from members of Congress, company insiders and large funds, each with the day it was filed. Leads to read, not signals.</p><div class="jb-slot"></div>`;
  if (!days.length) return `${head}${blk("insider", "Filings", "House trade reports, Form 4 filings and 13F highlights.", `<div class="empty ent"><b>No insider briefing yet.</b>Filings land here when a dated note is written.</div>`)}${notAdvice}`;
  const secBody = s => `${s.intro ? `<div class="ins-intro ent">${expand(md(s.intro), "", {lines: 2})}</div>` : ""}
      <div class="inslist">${s.items.map((it, ii) => insItem(it, insId(s._di, s._si, ii))).join("")}${(s.notes || []).map((n, ii) => insNote(n, insId(s._di, s._si, ii, true))).join("")}</div>`;
  const sec = (s, di, i) => {
    const [name, line] = INS_SEC[s.key] || [plain(s.label), ""];
    s._di = di; s._si = i;
    const tterm = INS_TERM[s.key] ? termTag(INS_TERM[s.key], esc(INS_TERM[s.key]) + " filings") + ". " : "";
    const sub = tterm + [s.scope ? esc(plain(s.scope)) : esc(line), di > 0 ? esc(dayLabel(days[di].date, {weekday: "long"})) : ""].filter(Boolean).join(". ");
    return blk("insider", di === 0 ? name : `${name}, ${dayLabel(days[di].date)}`, sub, secBody(s), {id: `${di}-${i}`, count: s.items.length,
      chip: di === 0 ? name : `${name} ${dateShort(days[di].date)}`});
  };
  const cav = d0.caveats ? blk("insider", "Caveats", "What these filings can't tell you.", `<div class="caveat ent">${expand(md(d0.caveats), "", {lines: 3})}</div>`, {id: "caveats"}) : "";
  return head + d0.sections.map((s, i) => sec(s, 0, i)).join("") + cav
    + days.slice(1).map((d, k) => d.sections.map((s, i) => sec(s, k + 1, i)).join("")).join("") + notAdvice;
}
/* in-page jumps (ranking ticker -> lead, chips -> sections) use buttons, never the hash, so tab routes and Back stay intact */
document.addEventListener("click", e => {
  const b = e.target.closest("[data-jump]"); if (!b || !$("#view").contains(b)) return;
  e.preventDefault(); jumpTo(b.dataset.jump);
});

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
function paperHook() {
  const st = (INV().deepdives || []).find(d => d.verdict === "study"), nc = nextClose();
  const first = st ? `${esc(st.ticker)} is the first study-rated note, so it is the first name eligible for a paper test.` : "The paper book starts with the first study-rated note.";
  const when = nc.label === "today" ? "today, around 1:30 PM Pacific" : `${longDay(nc.d)}, around 1:30 PM Pacific`;
  return `<div class="hookcard ent"><p class="hook-1"><b>Nothing in the paper book yet.</b> ${first}</p>
    <p class="hook-2">Once it has a position, the book shows up here after the next weekday export. The earliest is ${esc(when)}. Then this screen adds the line against SPY, the positions and the paper log.</p></div>`;
}
function portfolio() {
  const P = PAPER(), pos = P.positions || [], ord = P.orders || [], pts = eqSeries();
  const head = `<h1 class="page-title ent">Portfolio ${PAPER_BADGE}</h1>
    <p class="page-sub ent">A paper book that tests the desk's notes against SPY${P.haircut_bps != null ? `, after a ${esc(String(P.haircut_bps))} bp cost haircut` : ""}. No real money.</p><div class="jb-slot"></div>`;
  const empty = !pos.length && !ord.length && !pts;
  const last = pts ? pts[pts.length - 1] : null, upl = pos.reduce((a, p) => a + (p.pl || 0), 0), hasPl = pos.some(p => p.pl != null);
  const vsSpy = last && last.s != null ? last.b - last.s : null;
  const ledger = empty ? paperHook() : `<ul class="ledger ent">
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
  const chart = eqChart(pts) + (pts && !P.equity_net ? `<p class="quiet ent">The export has no after-cost column, so this line is before the haircut.</p>` : "");
  if (empty) return `${head}
    ${blk("portfolio", "Overview", "When the paper book starts, and what you'll see here.", ledger)}${notAdvice}`;
  return `${head}
    ${blk("portfolio", "Overview", "Book value and how it compares with SPY.", ledger)}
    ${blk("portfolio", "Book vs SPY", "Percent change since the first daily export.", chart, {id: "chart", chip: "Chart"})}
    ${blk("portfolio", "Positions", "Open paper positions right now.", posT, {count: pos.length || null})}
    ${blk("portfolio", "Order log", "Every paper order, newest first.", ordL, {id: "log", count: ord.length || null})}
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
// "BATCH_CYC_20261128_008" -> "Run 8, Nov 28": no batch ids on screen
const runName = id => {
  const m = String(id || "").match(/(\d{4})(\d{2})(\d{2})_0*(\d+)$/);
  return m ? `Run ${m[4]}, ${dateShortD(`${m[1]}-${m[2]}-${m[3]}`)}` : "Lab run";
};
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
  return `<article class="arena lab-sec"><div class="run-head"><div><b>${esc(plain(a.name))}</b></div>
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
  const r0 = (L.runs || [])[0], b = k => (L.badges.find(x => x.key === k) || {}).n || 0;
  const overview = `<p class="lab-status lab-sec"><b>${esc(r0 ? RUN_STATE[r0.status] || "Paused" : "Paused")}.</b> ${b("first") ? `${fmtN(b("first"))} ideas passed the first screen; ${b("live") ? `${fmtN(b("live"))} passed every test` : "none passed every test"}.` : "No idea has passed the first screen yet."}</p>
  <ul class="lbadges lab-sec" aria-label="Levels">${L.badges.map(b => `<li class="lb ${b.earned ? "on" : ""}"><b class="num">${fmtN(b.n)}</b><span>${esc(b.label)}</span><small>${esc(plain(b.note))}</small></li>`).join("")}</ul>`;
  const runs = L.runs.length ? L.runs.map(runCard).join("") : `<div class="empty"><b>No batch runs yet.</b></div>`;
  const shelf = L.shelf.length ? `<ul class="shelf lab-sec">${L.shelf.map(s => `<li><b>${esc(plain(s.label))}</b><span>${esc(runName(s.run))}${s.trades != null ? `, ${s.trades} trades` : ""}${s.avgR != null ? `, ${fmtR(s.avgR)} per trade` : ""}</span></li>`).join("")}</ul>`
    : `<div class="shelf-empty lab-sec"><b>No survivors yet.</b>An idea lands here only after it passes every test, including the luck check.</div>`;
  return `${back}<h1 class="page-title">Lab archive</h1><p class="page-sub">The paused forex research lab, read-only. What it tested, and what was left standing.</p><div class="jb-slot"></div>
  ${blk("lab", "Overview", "Every version tested, and the levels the lab reached.", overview)}
  ${blk("lab", "Runs", esc(freshTxt ? freshTxt + "." : "Large screens of many variants at once."), runs, {id: "runs", chip: "Runs"})}
  ${blk("lab", "Just tested", "The latest variants and whether they made it.", recent.length ? `<ul class="recent lab-sec">${recent.slice().reverse().map(x => `<li class="${x.verdict}"><span>${esc(plain(x.label))}</span><span>${x.verdict === "pass" ? "Passed" : "Out"}</span></li>`).join("")}</ul>` : `<p class="quiet">Nothing tested recently.</p>`, {id: "recent", chip: "Recent"})}
  ${blk("lab", "Survivor shelf", "Ideas that passed every test.", shelf, {id: "shelf", chip: "Shelf"})}
  ${blk("lab", "Arena", "The lab bot on the demo account, with tiny bets.", arena(L.arena))}`;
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
    <h1>Desk Buddy</h1><p class="lock-what">A private research desk: public filings, news and notes, ranked daily.</p><p>Enter your passcode to open it.</p>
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

/* ---------- orientation: sticky jump chips, top-bar subtitle, scroll spy and one modest section reveal ----------
   Chips and menu rows scroll to in-page anchors (never the hash), so tab routes, history and the reader Back stay as they
   were. The chip bar pins under the top bar and its backdrop fades in as it pins (opacity only). Sections below the fold
   rise in once (y 12px, opacity), never a per-card stagger. Reduced motion: no reveal, no tweens; the bar still pins. */
const ORIENT = {secs: [], cur: null, bar: null, pick: null, hidden: new Set()};
function orient(withReveal = true) {
  $$("#view .jumpbar").forEach(x => x.remove());
  const secs = $$("#view .blk[data-sec]:not([hidden])");
  Object.assign(ORIENT, {secs, cur: null, bar: null, pick: null});
  if (secs.length >= 2) {
    const bar = document.createElement("nav");
    bar.className = "jumpbar"; bar.setAttribute("aria-label", "Sections on this screen");
    bar.innerHTML = `<div class="jb-in">${secs.map(s => `<button type="button" data-jump="${s.id}">${esc(s.dataset.chip)}${s.dataset.count ? `<span class="num">${esc(s.dataset.count)}</span>` : ""}</button>`).join("")}</div>`;
    const slot = $("#view .jb-slot");
    if (slot) slot.replaceWith(bar); else secs[0].before(bar);
    ORIENT.bar = bar;
  }
  document.documentElement.style.setProperty("--jb-h", (ORIENT.bar ? ORIENT.bar.offsetHeight : 0) + "px");
  fitMore();
  if (withReveal) reveal();
  spy(true);
}
function setSub(t) {
  const el = $("#topsub"); if (!el || el.textContent === t) return;
  el.textContent = t;
  if (t && moving()) { G.killTweensOf(el); G.fromTo(el, {autoAlpha: 0, y: 4}, {autoAlpha: 1, y: 0, duration: .24, ease: "power2.out", clearProps: "transform,opacity,visibility"}); }
}
function spy(force) {
  const secs = ORIENT.secs.filter(s => s.isConnected);
  if (!UNLOCKED || !secs.length) { setSub(""); return; }
  if (MENU_OPEN) return;
  const topB = $(".top").getBoundingClientRect().bottom, bar = ORIENT.bar;
  if (bar) {
    const pinned = scrollY > 0 && bar.getBoundingClientRect().top <= topB + 1;
    if (pinned !== bar.classList.contains("pinned")) { bar.classList.toggle("pinned", pinned); document.body.classList.toggle("jb-pinned", pinned); }
  }
  const line = topB + (bar ? bar.offsetHeight : 0) + 32;
  const atEnd = scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
  let cur = secs[0];
  for (const s of secs) if (s.getBoundingClientRect().top <= line) cur = s;
  // a jumped-to section stays current only while it sits at the reading line (or the page cannot scroll further)
  if (ORIENT.pick && (!ORIENT.pick.isConnected || (!atEnd && performance.now() - ORIENT.pickT > 1200 && Math.abs(ORIENT.pick.getBoundingClientRect().top - line) > 72))) ORIENT.pick = null;
  if (ORIENT.pick) cur = ORIENT.pick;
  else if (atEnd) cur = secs[secs.length - 1];
  if (atEnd) ORIENT.hidden.forEach(showSec);                    // never leave the last section hidden
  partCue();
  if (cur === ORIENT.cur && !force) return;
  ORIENT.cur = cur;
  setSub(cur.dataset.sec);
  if (bar) {
    let on = null;
    bar.querySelectorAll("button").forEach(b => { const a = b.dataset.jump === cur.id; b.setAttribute("aria-current", a ? "true" : "false"); if (a) on = b; });
    const inn = bar.firstElementChild;
    if (on && (on.offsetLeft < inn.scrollLeft + 12 || on.offsetLeft + on.offsetWidth > inn.scrollLeft + inn.clientWidth - 12))
      inn.scrollTo({left: Math.max(0, on.offsetLeft - 20), behavior: moving() && !force ? "smooth" : "auto"});
  }
}
let SPY_RAF = 0;
window.addEventListener("scroll", () => { if (!SPY_RAF) SPY_RAF = requestAnimationFrame(() => { SPY_RAF = 0; spy(); }); }, {passive: true});
["wheel", "touchstart", "keydown"].forEach(t => window.addEventListener(t, e => {
  if (t === "keydown" && !/^(Arrow|Page|Home|End| )/.test(e.key)) return;
  ORIENT.pick = null;                                           // the user is scrolling again: follow the page
}, {passive: true}));
window.addEventListener("resize", () => { if (UNLOCKED && ORIENT.bar) document.documentElement.style.setProperty("--jb-h", ORIENT.bar.offsetHeight + "px"); });
function showSec(s) {
  if (!ORIENT.hidden.has(s)) return;
  ORIENT.hidden.delete(s);
  if (REVEAL_IO) REVEAL_IO.unobserve(s);
  if (moving()) track(G.to(s, {autoAlpha: 1, y: 0, duration: .45, ease: "power2.out", clearProps: "transform,opacity,visibility"}));
  else if (G) G.set(s, {clearProps: "transform,opacity,visibility"});
}
function reveal() {
  if (REVEAL_IO) { REVEAL_IO.disconnect(); REVEAL_IO = null; }
  ORIENT.hidden = new Set();
  if (!moving() || !("IntersectionObserver" in window)) return;
  const below = ORIENT.secs.filter(s => s.getBoundingClientRect().top > innerHeight - 8);
  if (!below.length) return;
  G.set(below, {autoAlpha: 0, y: 12});
  below.forEach(s => ORIENT.hidden.add(s));
  REVEAL_IO = new IntersectionObserver(ents => ents.forEach(en => { if (en.isIntersecting) showSec(en.target); }), {rootMargin: "0px 0px -6% 0px"});
  below.forEach(s => REVEAL_IO.observe(s));
}
function jumpTo(id, focus, smooth = true) {
  const el = document.getElementById(id); if (!el) return;
  const sec = el.classList.contains("blk") ? el : el.closest(".blk");
  if (sec) showSec(sec);
  if (el.classList.contains("blk")) { ORIENT.pick = el; ORIENT.pickT = performance.now(); spy(true); }
  // near the end of a page, add just enough room below so the target can still reach the top (Sources, last parts)
  const view = $("#view"), margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
  view.style.paddingBottom = "";
  const want = el.getBoundingClientRect().top + scrollY - margin, max = document.documentElement.scrollHeight - innerHeight;
  if (want > max + 1) view.style.paddingBottom = Math.ceil(want - max) + "px";
  el.scrollIntoView({behavior: moving() && smooth ? "smooth" : "auto", block: "start"});
  const h = el.querySelector(".blk-h h2");
  if (focus && h) h.focus({preventScroll: true});
}

/* ---------- routing, render + transitions ---------- */
function route(h) {
  let r = decodeURIComponent((h || location.hash || "#today").slice(1));
  if (OLD_ROUTES[r]) r = OLD_ROUTES[r];
  if (r.startsWith("dd/")) return {tab: "dd", id: r.slice(3), nav: "deepdives"};
  if (r === "lab") return {tab: "lab", nav: null};
  return TABS.includes(r) ? {tab: r, nav: r} : {tab: "today", nav: "today"};
}
/* ---------- Back: one in-app history over sections, readers, sector views and sheets ----------
   NAV_STACK[i] = {h, sector, sheet, y}; each browser history entry carries {db, i} in history.state, so the on-screen
   Back, history.back() and the iOS edge-swipe all walk the same list. Hash moves go through hashchange; sector filters
   and sheets push same-hash entries that come back through popstate. Scroll is saved per entry, not per hash. */
const READERS = {dd: 1, lab: 1};                                // reader layout: the back control replaces the menu button
const TAB_LABEL = {today: "Today", news: "News", crypto: "Crypto", insider: "Insider", portfolio: "Portfolio", deepdives: "Deep-dives", scorecard: "Scorecard", watchlist: "Watchlist"};
const NAV_SID = Math.random().toString(36).slice(2, 10);
let NAV_STACK = [], NAV_POS = 0, PEND_SECTOR = null, SHEET = null;
const curHash = () => location.hash || "#today";
const navState = i => ({db: NAV_SID, i});
const navKnown = s => !!(s && s.db === NAV_SID && NAV_STACK[s.i]);
const navCur = () => NAV_STACK[NAV_POS];
function navReset(h) {                                          // first entry of this session (boot, unlock)
  NAV_STACK = [{h: h || curHash(), sector: "", sheet: null, y: 0}]; NAV_POS = 0;
  history.replaceState(navState(0), "", NAV_STACK[0].h);
}
function navPush(extra) {                                       // a same-hash entry: sector filter or sheet
  const c = navCur(); if (c) c.y = scrollY;
  NAV_STACK = NAV_STACK.slice(0, NAV_POS + 1);
  NAV_STACK.push({h: curHash(), sector: SECTOR, sheet: null, y: scrollY, ...extra});
  if (NAV_STACK.length > 40) NAV_STACK.shift();
  NAV_POS = NAV_STACK.length - 1;
  history.pushState(navState(NAV_POS), "", curHash());
  setBack();
}
function navLabel(e) {
  const rt = route(e.h);
  if (rt.tab === "today" && e.sector) return e.sector;
  if (rt.tab === "lab") return "Lab";
  return titleFor(rt);
}
function backTarget() {                                         // where Back goes, or null on the bare home screen
  if (!UNLOCKED || !DATA) return null;
  if (NAV_POS > 0) return NAV_STACK[NAV_POS - 1];
  const c = navCur() || {};
  if (route().tab === "today" && !SECTOR && !c.sheet && !SHEET) return null;
  return {h: "#today", sector: "", sheet: null, y: 0};          // landed here directly: Today is home
}
function setBack() {
  const b = $("#topback"), rt = route();
  document.body.classList.toggle("reading", !!(READERS[rt.tab] && UNLOCKED));
  if (!b) return;
  const t = backTarget(), was = !b.hidden && !b._leaving, lbl = t ? navLabel(t) : "", l = b.querySelector(".tb-l");
  document.body.classList.toggle("has-back", !!t);
  if (G) G.killTweensOf(b);
  b._leaving = false;
  if (!t) {
    if (!was || !moving()) { b.hidden = true; if (G) G.set(b, {clearProps: "opacity,visibility,transform"}); return; }
    b._leaving = true;
    G.to(b, {autoAlpha: 0, duration: .14, ease: "power1.in", onComplete: () => { b.hidden = true; b._leaving = false; G.set(b, {clearProps: "opacity,visibility,transform"}); }});
    return;
  }
  const changed = l.textContent !== lbl;
  b.hidden = false;
  b.setAttribute("href", t.h);
  l.textContent = lbl;
  b.setAttribute("aria-label", "Back to " + lbl);
  if (!moving()) { if (G) G.set(b, {clearProps: "opacity,visibility,transform"}); return; }
  if (!was) G.fromTo(b, {autoAlpha: 0, y: 4}, {autoAlpha: 1, y: 0, duration: .22, ease: "power2.out", clearProps: "opacity,visibility,transform"});
  else if (changed) G.fromTo(l, {autoAlpha: 0, y: 3}, {autoAlpha: 1, y: 0, duration: .2, ease: "power2.out", clearProps: "opacity,visibility,transform"});
  else G.set(b, {clearProps: "opacity,visibility,transform"});
}
function goBack(e) {
  if (e) e.preventDefault();
  if (NAV_POS > 0) { history.back(); return; }                 // same path as edge-swipe and the browser back button
  if (!backTarget()) return;
  if (SHEET) SHEET._closeNow();
  const was = route().tab;
  SECTOR = ""; navReset("#today");                             // no history in this session: replace, so Back never loops
  if (was === "today") { setSector("", true, false); scrollTo(0, 0); setBack(); return; }
  render({fade: true, scroll: 0});
  if (!moving()) scrollTo(0, 0);
}
/* apply the entry we just walked to (back or forward); hash already matches */
function navApply(prevTab, restoreY) {
  const to = navCur();
  if (SEARCH_OPEN) closeSearch(false);
  if (MENU_OPEN) closeMenu({instant: true, focus: false});
  if (SHEET && !to.sheet) SHEET._closeNow();
  if (CUR_TAB === "today" && route().tab === "today" && prevTab === "today") {
    if (to.sector !== SECTOR) { setSector(to.sector, true, false); if (restoreY != null) scrollTo(0, restoreY); }
  } else SECTOR = to.sector || "";
  if (to.sheet && !SHEET) openSheetFor(to.sheet);
  setBack();
}
function openSheetFor(s) { if (!UNLOCKED || !s) return; if (s.k === "tk") tickerSheet(s.t, true); else if (s.k === "settings") settings(true); }
function render(opts = {}) {
  const view = $("#view"), rt = route();
  setBack();
  document.body.classList.toggle("locked", !UNLOCKED);
  setTitle(rt);
  if (!UNLOCKED && MENU_OPEN) closeMenu({instant: true, focus: false});
  const paint = () => {
    killView();
    if (!UNLOCKED || !DATA) { view.innerHTML = lockScreen(); bindLock(); CUR_TAB = null; ORIENT.secs = []; ORIENT.bar = null; setSub(""); document.body.classList.remove("jb-pinned"); return; }
    view.innerHTML = rt.tab === "dd" ? reader(rt.id) : ({today, news, crypto: cryptoView, insider, portfolio, deepdives, scorecard, watchlist, lab}[rt.tab])();
    CUR_TAB = rt.tab;
    if (rt.tab === "scorecard") bindScore();
    if (rt.tab === "portfolio") bindPort();
    if (rt.tab === "watchlist") bindWatch();
    if (rt.tab === "today") bindToday();
    if (rt.tab === "crypto") bindCrypto();
    if (rt.tab === "lab") bindLab();
    if (rt.tab === "dd") bindReader();
    $$("tr.go").forEach(tr => tr.onclick = e => { if (!e.target.closest("a")) location.hash = "#dd/" + encodeURIComponent(tr.dataset.dd); });
    if (ENTRANCE && rt.tab !== "lab") { ENTRANCE = false; entrance(); }
    view.style.paddingBottom = "";
    orient(false);                                               // chip bar first, so the restored scroll lands on the same content
    if (opts.scroll != null) scrollTo(0, opts.scroll);
    reveal(); spy(true);
    if (PENDING) { const id = PENDING; PENDING = null; requestAnimationFrame(() => landOn(id, false)); }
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
  return rt.tab === "lab" ? "Lab archive" : TAB_LABEL[rt.tab] || "Desk Buddy";
}
function setTitle(rt) {
  const el = $("#toptitle"), t = titleFor(rt);
  if (!el || el.textContent === t) return;
  el.textContent = t; setSub("");
  if (moving()) { G.killTweensOf(el); G.fromTo(el, {autoAlpha: 0, x: -4}, {autoAlpha: 1, x: 0, duration: .26, ease: "power2.out", clearProps: "transform,opacity,visibility"}); }
}

/* ---------- section menu: a left drawer with a live preview per screen ----------
   Spring open (transform/opacity only), modest row stagger, blurred backdrop. Closes on outside tap, Escape, the close
   button, a left swipe, or any navigation. Rows are a keyboard list (arrows, Home/End, Enter); focus is trapped while open
   and returns to the menu button. Reduced motion: instant open and close, no stagger, no spring. */
const NAV_ICO = {
  today: '<path d="M5 6.5h14M5 12h14M5 17.5h9"/>',
  news: '<path d="M5 5.5h11v12.5a1.5 1.5 0 0 0 1.5 1.5H6.5A1.5 1.5 0 0 1 5 18V5.5ZM16 9h3v9a1.5 1.5 0 0 1-3 0M8 9h5M8 12.5h5M8 16h3"/>',
  crypto: '<ellipse cx="12" cy="6.5" rx="6.5" ry="2.8"/><path d="M5.5 6.5v5.5c0 1.5 2.9 2.8 6.5 2.8s6.5-1.3 6.5-2.8V6.5M5.5 12v5.5c0 1.5 2.9 2.8 6.5 2.8s6.5-1.3 6.5-2.8V12"/>',
  insider: '<path d="M4 9.5 12 5l8 4.5M6 10.5v6.5M10 10.5v6.5M14 10.5v6.5M18 10.5v6.5M4 19.5h16"/>',
  portfolio: '<path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5H12V3.5ZM15 3.9A8.5 8.5 0 0 1 20.1 9H15V3.9Z"/>',
  deepdives: '<path d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1-1.5ZM14 3.5V8h4M9 12.5h6M9 16h4"/>',
  scorecard: '<path d="M4 20h16M7 16v-5M12 16V6M17 16v-8"/>',
  watchlist: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0M15.5 6.2a3 3 0 0 1 0 5.6M17.5 14.2A5 5 0 0 1 20.5 19"/>',
  lab: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3"/>',
  settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2.2"/><circle cx="8" cy="17" r="2.2"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
};
const navIco = k => `<span class="nm-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${NAV_ICO[k]}</svg></span>`;
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
// the lab's run times are full ISO timestamps, not desk-day keys: format either, or nothing when it will not parse
function labRunDate(v) {
  if (!v) return "";
  const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? dayNoon(v) : new Date(v);
  return isNaN(d) ? "" : d.toLocaleDateString("en-US", {timeZone: DESK_TZ, month: "short", day: "numeric"});
}
function preview(k) {                                          // {meta, line, thumb}; calm copy when empty
  const I = INV();
  if (k === "today") {
    const d = (I.leads || [])[0], it = d && d.items[0], top = (SIGNALS().rows || [])[0];
    if (!d) return {line: top ? `Top of the ranking: ${top.ticker}` : "No leads yet.", meta: ""};
    return {meta: `${d.n_items || d.items.length} flagged · ${dayLabel(d.date)}`,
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
  if (k === "crypto") {
    const items = CRYPTO().items || [];
    if (!items.length) return {line: "No crypto headlines right now.", meta: ""};
    const latest = items.reduce((a, it) => !a || it.t > a.t ? it : a, null), nx = items.filter(it => it.holding).length;
    const withImg = [latest, ...items].find(it => { const u = newsUrl(it.url); return u && httpsOnly(mediaOf(it.url, u).img); });
    const m = withImg ? mediaOf(withImg.url, newsUrl(withImg.url)) : null;
    return {meta: `${plural(items.length, "item")}${nx ? ` · ${nx} XRP` : ""} · ${ago(latest.t)}`, line: plain(latest.headline),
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
    return {meta: plural(sc.length, "pick"), line: ex.length ? `${ex.filter(r => r.excess > 0).length} of ${ex.length} ahead of SPY` : `First prices after ${closeWord(nextClose())}`};
  }
  if (k === "watchlist") {
    const W = I.watchlist || {};
    return W.n_accounts ? {meta: plural(W.n_accounts, "account"), line: `${W.n_core || 0} read every weekday morning`} : {line: "No sources listed.", meta: ""};
  }
  if (k === "lab") {
    const L = DATA && DATA.lab, r = L && (L.runs || [])[0];
    return L ? {meta: "Archive", line: r ? `${RUN_STATE[r.status] || "Paused"}${labRunDate(r.updated) ? ` · last run ${labRunDate(r.updated)}` : ""}` : "Paused forex lab, read-only."} : {line: "Paused forex lab, read-only.", meta: "Archive"};
  }
  return {line: "Lock this device", meta: ""};
}
const NAV_MAIN = ["today", "news", "crypto", "insider", "portfolio", "deepdives", "scorecard", "watchlist"];
function navSubs(name) {                                     // the open screen's sections, as calm indented rows
  const secs = ORIENT.secs.filter(s => s.isConnected);
  if (secs.length < 2) return "";
  return `<div class="nm-subs" role="group" aria-label="Sections in ${esc(name)}">${secs.map(s =>
    `<button type="button" class="nm-sub" data-sec-id="${esc(s.id)}"${s === ORIENT.cur ? ' aria-current="location"' : ""}>${esc(s.dataset.sec)}</button>`).join("")}</div>`;
}
function navRow(k, cur) {
  const p = preview(k), name = k === "lab" ? "Lab archive" : k === "settings" ? "Settings" : TAB_LABEL[k];
  const inner = `${navIco(k)}<span class="nm-txt"><span class="nm-top"><span class="nm-name">${esc(name)}</span>${p.meta ? `<span class="nm-meta">${esc(p.meta)}</span>` : ""}</span>
    <span class="nm-prev">${esc(p.line)}</span></span>${p.thumb || ""}`;
  return k === "settings" ? `<button class="nm-row" type="button" data-k="settings">${inner}</button>`
    : `<a class="nm-row" href="#${k}" data-k="${k}"${k === cur ? ' aria-current="page"' : ""}>${inner}</a>${k === cur ? navSubs(name) : ""}`;
}
let MENU_OPEN = false;
const menuEl = () => $("#navmenu"), menuRows = () => $$("#nm-list .nm-row, #nm-list .nm-sub");
function renderMenu() {
  const rt = route(), cur = rt.tab === "dd" ? "deepdives" : rt.tab;
  const secs = DESK().sector_list || [];
  $("#nm-list").innerHTML = `<div class="nm-inner"><button class="nm-search nm-row" type="button" data-k="search">${navIco("search")}<span class="nm-txt"><span class="nm-name">Search the desk</span><span class="nm-prev">Tickers, companies, sectors, news</span></span></button>
    ${NAV_MAIN.map(k => navRow(k, cur)).join("")}
    ${secs.length ? `<div class="nm-div" role="separator"></div><div class="nm-secs" role="group" aria-labelledby="nm-sec-h"><p class="nm-cap" id="nm-sec-h">Browse by sector</p>
      <div class="nm-sec-in">${secs.map(x => `<button type="button" class="nm-sec nm-row" data-sector-go="${esc(x.name)}">${esc(x.name)}${x.n ? `<span class="num">${x.n}</span>` : ""}</button>`).join("")}</div></div>` : ""}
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
    const sub = e.target.closest(".nm-sub");
    if (sub) { e.preventDefault(); if (panel._dragged) return; const id = sub.dataset.secId; closeMenu({focus: false}).then(() => jumpTo(id, true)); return; }
    const row = e.target.closest(".nm-row"); if (!row) return;
    if (panel._dragged) { e.preventDefault(); return; }
    if (row.dataset.k === "settings") { e.preventDefault(); closeMenu({focus: true}).then(() => settings()); return; }
    if (row.dataset.k === "search") { e.preventDefault(); closeMenu({instant: true, focus: false}).then(() => openSearch()); return; }
    if (row.dataset.sectorGo) { e.preventDefault(); const n = row.dataset.sectorGo; closeMenu({focus: false}).then(() => openSector(n)); return; }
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
function setInert(on, keepBack) {                              // keepBack: a sheet is open, the top-bar Back stays live
  const v = $("#view"), top = $(".top");
  if (v) v.inert = on;
  if (!top) return;
  top.inert = on && !keepBack;
  [...top.children].forEach(el => { if (el.id !== "topback") el.inert = on && !!keepBack; });
  document.body.classList.toggle("sheet-open", on && !!keepBack);
}
function sheet(html, nav) {                                     // nav: history entry to push, so Back and swipe-back close it
  if (SHEET) SHEET._closeNow(true);
  const bg = document.createElement("div"); bg.className = "sheet-bg";
  bg.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sh-t"><div class="grab" aria-hidden="true"></div>${html}</div>`;
  const panel = bg.querySelector(".sheet");
  const prev = document.activeElement;
  bg._closeNow = instant => {
    if (bg._closing) return bg._done;
    bg._closing = true;
    if (SHEET === bg) SHEET = null;
    document.removeEventListener("keydown", onKey);
    setInert(false);
    bg._done = new Promise(res => {
      const done = () => { bg.remove(); if (prev && prev.focus && prev.isConnected) prev.focus({preventScroll: true}); res(); };
      if (instant || !moving()) return done();
      G.to(panel, {yPercent: 100, duration: .24, ease: "power2.in"});
      G.to(bg, {autoAlpha: 0, duration: .24, onComplete: done});
    });
    setBack();
    return bg._done;
  };
  bg.close = () => {                                            // Close, Escape, backdrop: step back through history when the sheet owns an entry
    if (bg._closing) return bg._done;
    const c = navCur();
    if (SHEET === bg && c && c.sheet && NAV_POS > 0) {
      return new Promise(res => {
        bg._wait = res;
        history.back();                                         // popstate closes it, same as the browser and edge-swipe
        setTimeout(() => { if (!bg._closing) bg._closeNow(); res(); }, 800);
      }).then(() => bg._done);
    }
    return bg._closeNow();
  };
  const onKey = e => {
    if (e.key === "Escape") { e.preventDefault(); bg.close(); return; }
    if (e.key !== "Tab") return;                     // keep focus inside the sheet
    const f = focusables(panel); if (!f.length) return;
    const first = f[0], last = f[f.length - 1], inside = panel.contains(document.activeElement);
    if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus(); }
  };
  document.addEventListener("keydown", onKey);
  setInert(true, true);
  bg.onclick = e => { if (e.target === bg) bg.close(); };
  document.body.appendChild(bg);
  SHEET = bg;
  if (nav) navPush({sheet: nav}); else setBack();
  if (moving()) { G.from(bg, {autoAlpha: 0, duration: .22}); G.from(panel, {yPercent: 100, duration: .42, ease: "power3.out"}); }
  setTimeout(() => { const f = panel.querySelector("button"); if (f) f.focus({preventScroll: true}); }, 50);
  return bg;
}
function settings(fromHistory) {
  const bg = sheet(`<h2 id="sh-t">Settings</h2>
    <section class="sh-sec" aria-labelledby="sh-dev"><h3 id="sh-dev">This device</h3><p class="sh-sub">Hides the desk here until the passcode is entered again.</p>
      <button class="btn danger" id="locknow" type="button">Lock Desk Buddy</button></section>
    <section class="sh-sec" aria-labelledby="sh-arc"><h3 id="sh-arc">Archive</h3><p class="sh-sub">Older work you can still read.</p>
      <a class="linkrow" href="#lab" id="labl"><span class="lr-txt"><b>Lab archive</b><span>The paused forex research lab, read-only.</span></span>${CHEV}</a></section>
    <section class="sh-sec" aria-labelledby="sh-ab"><h3 id="sh-ab">About</h3>
      <p class="sh-sub">Research notes, not advice. Desk Buddy is read-only and never moves money. Days are Pacific time.</p></section>
    <button class="btn outline" id="close" type="button">Close</button>`, fromHistory ? null : {k: "settings"});
  bg.querySelector("#locknow").onclick = async () => { await bg.close(); lockApp(); };
  bg.querySelector("#labl").onclick = async e => { e.preventDefault(); await bg.close(); location.hash = "#lab"; };
  bg.querySelector("#close").onclick = () => bg.close();
}

/* ---------- boot ---------- */
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
navReset();
// hash moves (menu rows, links, Back across sections): a new entry, or a walk to one we already stamped
window.addEventListener("hashchange", () => {
  const next = route(), prev = CUR_TAB, h = curHash(), st = history.state, c = navCur();
  if (c) c.y = scrollY;
  let restore = 0;
  if (navKnown(st)) { NAV_POS = st.i; NAV_STACK[NAV_POS].h = h; restore = NAV_STACK[NAV_POS].y || 0; }
  else {
    NAV_STACK = NAV_STACK.slice(0, NAV_POS + 1);
    NAV_STACK.push({h, sector: next.tab === "today" && PEND_SECTOR ? PEND_SECTOR : "", sheet: null, y: 0});
    NAV_POS = NAV_STACK.length - 1;
    history.replaceState(navState(NAV_POS), "", h);
  }
  PEND_SECTOR = null;
  const to = navCur();
  if (SHEET && !to.sheet) SHEET._closeNow(true);
  SECTOR = to.sector || "";
  const dir = TABS.includes(next.tab) && TABS.includes(prev) ? TABS.indexOf(next.tab) - TABS.indexOf(prev) : 0;
  $("#tip").hidden = true;
  if (SEARCH_OPEN) closeSearch(false);
  const fromMenu = MENU_OPEN;
  if (fromMenu) closeMenu({focus: false});
  render({dir: prev && dir ? dir : 0, fade: !dir, scroll: restore});
  if (fromMenu) { const b = !$("#topback").hidden ? $("#topback") : $("#menubtn"); b.focus({preventScroll: true}); }
  if (!moving()) scrollTo(0, restore);                        // animated renders restore inside paint()
  if (to.sheet && !SHEET) openSheetFor(to.sheet);
});
// same-hash entries (sector filter, open sheet): popstate only; a hash move is left to hashchange above
window.addEventListener("popstate", e => {
  const c = navCur(), prevTab = CUR_TAB;
  if (!c || curHash() !== c.h) return;
  if (!SHEET) c.y = scrollY;
  if (navKnown(e.state)) NAV_POS = e.state.i;
  else {
    NAV_STACK = NAV_STACK.slice(0, NAV_POS + 1);
    NAV_STACK.push({h: curHash(), sector: SECTOR, sheet: null, y: scrollY});
    NAV_POS = NAV_STACK.length - 1;
    history.replaceState(navState(NAV_POS), "", curHash());
  }
  const w = SHEET && SHEET._wait;
  navApply(prevTab, navCur().y);
  if (w) w();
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
