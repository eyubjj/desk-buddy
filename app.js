/* Desk Buddy: read-only trading desk viewer + one pause switch. No trading buttons. */
const REPO = "eyubjj/desk-buddy";             // public app repo; holds only the encrypted site + the switch file
const SWITCH_PATH = "control/desk_switch.json";
const TOKEN_KEY = "deskbuddy_token";
const KEY_STORE = "deskbuddy_key";            // raw AES key, local to this phone
const KDF_STORE = "deskbuddy_kdf";
const TABS = ["home", "feed", "bots", "learn"];
let DATA = null, SWITCH = null, SWITCH_STATE = "loading", FILTER = "all", ENVELOPE = null, UNLOCKED = false, OFFLINE = false;
let ENTRANCE = true;                          // play the home entrance once per launch / unlock
let CUR_TAB = null;

/* ---------- glossary ---------- */
const GLOSS = [
  ["paper trade", "A trade with demo money at real prices. No real money is at risk."],
  ["pip", "The smallest usual step in a currency price. For EUR/USD that is 0.0001."],
  ["stop loss", "An exit set before the trade opens. If price moves the wrong way to that level, the bot closes the trade so the loss stays small."],
  ["profit target", "The price where the bot takes its win and closes the trade."],
  ["R", "The amount a trade risked. +2R means it won twice what it risked. −1R means it lost exactly what it risked."],
  ["win rate", "The share of closed trades that made money. 6 of 10 is 60%."],
  ["spread", "The gap between the buy and sell price, paid on every trade. Many small trades pay it many times."],
  ["edge", "A rule that wins more than it loses over many trades, after costs."],
  ["backtest", "Running an idea on past prices to see how it would have done."],
  ["lab", "Where ideas that pass the backtest trade the demo account with tiny bets, to check they still work today."],
  ["drawdown", "How far the account has fallen from its highest point."],
  ["safety brake", "If the account falls 2% in one day, every bot stops opening trades until the next day."],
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
  if (location.hash && location.hash !== "#home") history.replaceState(null, "", "#home");
  render({fade: true});
  loadSwitch();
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
      if (!offline) loadSwitch();
      return;
    }
  }
  UNLOCKED = false; DATA = null; setFresh(); render(BOOTING ? {fade: true} : {}); BOOTING = false;
}
async function loadSwitch() {
  try {
    const tok = localStorage.getItem(TOKEN_KEY);
    if (tok) {
      const r = await fetch(`https://api.github.com/repos/${REPO}/contents/${SWITCH_PATH}`, {headers: {Authorization: "Bearer " + tok, Accept: "application/vnd.github+json"}, cache: "no-store"});
      if (r.status === 404) SWITCH = {entries: "on"};
      else if (r.ok) { const j = await r.json(); SWITCH = JSON.parse(atob(j.content.replace(/\n/g, ""))); SWITCH._sha = j.sha; }
      else throw new Error(r.status);
    } else {
      const r = await fetch(`https://raw.githubusercontent.com/${REPO}/main/${SWITCH_PATH}?t=${Date.now()}`, {cache: "no-store"});
      SWITCH = r.ok ? await r.json() : (r.status === 404 ? {entries: "on"} : null);
      if (!SWITCH) throw new Error(r.status);
    }
    SWITCH_STATE = "ok";
  } catch (e) { SWITCH = DATA && DATA.switch ? DATA.switch : null; SWITCH_STATE = "failed"; }
  updateSwitch();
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

/* ---------- chart ---------- */
function chartWidth() {
  const v = $("#view"), cs = getComputedStyle(v);
  return Math.max(280, Math.min(560, v.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) + 8));
}
function chart(eq, start) {
  if (!eq || eq.length < 2) return `<div class="chart-empty">The balance chart starts after the first trade closes.</div>`;
  const W = Math.round(chartWidth()), H = 188, T = 22, B = 26, L = 4, R = 10;
  const vs = eq.map(p => p.v), lo0 = Math.min(start, ...vs), hi0 = Math.max(start, ...vs);
  const pad = (hi0 - lo0) * .14 || Math.max(1, start * .002), lo = lo0 - pad, hi = hi0 + pad;
  const x = i => L + i * (W - L - R) / (eq.length - 1), y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const pts = eq.map((p, i) => [x(i), y(p.v)]);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
  const base = y(start), last = pts[pts.length - 1], endCls = signCls(vs[vs.length - 1] - start);
  const area = `${line}L${last[0].toFixed(1)},${base.toFixed(1)}L${L},${base.toFixed(1)}Z`;
  const goesUp = vs.find(v => Math.abs(v - start) > .004) > start;
  const lblY = goesUp ? base + 15 : base - 7;
  const t0 = eq[0].t || eq[1].t, t1 = eq[eq.length - 1].t;
  return `<figure class="chart">
    <svg id="eq" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Balance after each closed trade, from ${money(start)} to ${money(vs[vs.length - 1])}">
      <defs>
        <clipPath id="cu"><rect x="0" y="0" width="${W}" height="${base.toFixed(1)}"/></clipPath>
        <clipPath id="cd"><rect x="0" y="${base.toFixed(1)}" width="${W}" height="${H}"/></clipPath>
        <clipPath id="rv"><rect id="rvr" x="0" y="-20" width="${W + 20}" height="${H + 40}"/></clipPath>
      </defs>
      <line class="base" x1="${L}" x2="${W}" y1="${base.toFixed(1)}" y2="${base.toFixed(1)}"/>
      <text class="lbl" x="${L}" y="${lblY.toFixed(1)}">Start ${money(start)}</text>
      <g clip-path="url(#rv)">
        <path class="a-up" d="${area}" clip-path="url(#cu)"/>
        <path class="a-down" d="${area}" clip-path="url(#cd)"/>
        <path class="line" d="${line}"/>
        <circle class="end ${endCls}" cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="5.5"/>
      </g>
      <line class="scrub" x1="0" x2="0" y1="${T - 8}" y2="${H - B}"/>
      <circle class="sdot" r="4.5" cx="0" cy="0"/>
      ${t0 ? `<text class="lbl" x="${L}" y="${H - 6}">${esc(shortDate(t0))}</text>` : ""}
      ${t1 ? `<text class="lbl" x="${W - 2}" y="${H - 6}" text-anchor="end">${esc(dayKey(t1) === "Today" ? "Today" : shortDate(t1))}</text>` : ""}
    </svg>
  </figure>
  <p class="readout" id="readout"></p>`;
}
function readoutIdle() {
  const eq = DATA.account.equity, n = eq.length - 1;
  return n > 0 ? `${n} closed trade${n === 1 ? "" : "s"} since ${esc(shortDate(eq[0].t || eq[1].t))}. Drag to inspect.` : "";
}
function bindChart() {
  const svg = $("#eq"), ro = $("#readout");
  if (!svg || !ro) return;
  ro.innerHTML = readoutIdle();
  const eq = DATA.account.equity, start = DATA.account.start;
  const vb = svg.viewBox.baseVal, W = vb.width, L = 4, R = 10, H = vb.height, T = 22, B = 26;
  const vs = eq.map(p => p.v), lo0 = Math.min(start, ...vs), hi0 = Math.max(start, ...vs);
  const pad = (hi0 - lo0) * .14 || Math.max(1, start * .002), lo = lo0 - pad, hi = hi0 + pad;
  const x = i => L + i * (W - L - R) / (eq.length - 1), y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const rule = svg.querySelector(".scrub"), dot = svg.querySelector(".sdot");
  const show = e => {
    const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width;
    const i = Math.max(0, Math.min(eq.length - 1, Math.round((px - L) / ((W - L - R) / (eq.length - 1)))));
    const p = eq[i], cx = x(i).toFixed(1);
    rule.setAttribute("x1", cx); rule.setAttribute("x2", cx); rule.style.opacity = 1;
    dot.setAttribute("cx", cx); dot.setAttribute("cy", y(p.v).toFixed(1)); dot.style.opacity = 1;
    const d = p.v - start;
    ro.innerHTML = i === 0 ? `<b>${money(p.v)}</b> at the start` :
      `<b>${money(p.v)}</b> <span class="${signCls(d)}">${money(d, true)}</span> vs start, after trade ${i}${p.t ? ", " + esc(shortDate(p.t)) + " " + esc(timeOf(p.t)) : ""}`;
  };
  const hide = () => { rule.style.opacity = 0; dot.style.opacity = 0; ro.innerHTML = readoutIdle(); };
  svg.addEventListener("pointerdown", show);
  svg.addEventListener("pointermove", e => { if (e.pointerType === "mouse" || e.buttons || e.pressure) show(e); });
  ["pointerup", "pointerleave", "pointercancel"].forEach(ev => svg.addEventListener(ev, hide));
}

/* ---------- home ---------- */
function todayChange() {
  const today = deskDay(new Date());
  return DATA.feed.filter(f => (f.kind === "win" || f.kind === "loss") && f.bot !== "MEME" && f.amount != null && deskDay(f.t) === today)
    .reduce((a, f) => a + f.amount, 0);
}
function switchOn() {
  const s = SWITCH || (DATA && DATA.switch);
  return !s || String(s.entries || "on").toLowerCase() !== "off";
}
function switchCopy() {
  const on = switchOn();
  let p = on ? "Turn off to pause new entries. Open trades keep their exits." : "No new entries. Open trades still close on their rules.";
  if (SWITCH_STATE === "failed") p += " Couldn't check the latest state.";
  return {on, t: on ? "New trades allowed" : "New trades paused", p};
}
function switchPanel() {
  const c = switchCopy();
  return `<div class="control ${c.on ? "" : "off"}" id="ctl">
    <div class="txt"><b id="ctl-t">${c.t}</b><p id="ctl-p">${esc(c.p)}</p></div>
    <button class="toggle ${c.on ? "on" : ""}" id="sw" role="switch" aria-checked="${c.on}" aria-label="Allow new trades"></button></div>`;
}
function updateSwitch() {
  const ctl = $("#ctl"); if (!ctl) return;
  const c = switchCopy(), was = ctl.classList.contains("off") ? false : true;
  ctl.classList.toggle("off", !c.on);
  $("#sw").classList.toggle("on", c.on); $("#sw").setAttribute("aria-checked", c.on);
  $("#ctl-t").textContent = c.t; $("#ctl-p").textContent = c.p;
  if (was !== c.on && moving()) track(G.fromTo("#ctl .txt", {autoAlpha: .25, x: c.on ? -6 : 6}, {autoAlpha: 1, x: 0, duration: .35, ease: "power2.out"}));
}
function home() {
  const a = DATA.account, live = a.mode === "LIVE", t = todayChange(), last = a.last_day;
  const diff = a.balance - a.start, s = DATA.streak || {};
  const running = DATA.bots.filter(b => b.status === "running" && b.kind !== "research");
  const streakTxt = !s.type ? "No closed trades yet" : s.type === "win" ? `${s.n} win${s.n > 1 ? "s" : ""} in a row` : `${s.n} loss${s.n > 1 ? "es" : ""} in a row`;
  const wr = a.total_trades ? Math.round(100 * a.wins / a.total_trades) : 0;
  const lastIsToday = last && last.date === deskDay(new Date());
  const lastTxt = last && !lastIsToday ? `Last trading day, ${esc(dayLabel(last.date, {weekday: "short"}))}: <span class="${signCls(last.change)}">${money(last.change, true)}</span>${last.trades ? ` over ${last.trades} trade${last.trades === 1 ? "" : "s"}` : ""}.` : "";
  const latest = DATA.feed.slice(0, 4);
  return `
  <section class="acct" aria-label="Account">
    <div class="acct-head"><span class="badge ${live ? "live" : "paper"}">${live ? "Real money" : "Paper"}</span><span>${live ? "Live account" : "Demo account"}</span></div>
    <span class="sr">Balance ${money(a.balance)}</span>
    <div class="bal" id="bal" aria-hidden="true">${balHTML(a.balance)}</div>
    <div class="figs">
      <div class="fig"><span>Today</span><b id="today" class="${signCls(t)}">${money(t, true)}</b></div>
      <div class="fig"><span>Since start</span><b id="since" class="${signCls(diff)}">${money(diff, true)}</b></div>
    </div>
    ${lastTxt ? `<p class="lastday">${lastTxt}</p>` : ""}
    ${chart(a.equity, a.start)}
  </section>
  <div class="home-rest">
    ${switchPanel()}
    <h2 class="sec">Desk</h2>
    <ul class="ledger">
      <li><span class="k">Watching the market</span><span class="v">${running.length} bot${running.length === 1 ? "" : "s"}<small>${esc(running.map(b => plain(b.name)).join(", ") || "None running")}</small></span></li>
      <li><span class="k">Open trades</span><span class="v">${a.open}</span></li>
      <li><span class="k">Streak</span><span class="v">${streakTxt}</span></li>
      <li><span class="k"><span class="term" data-t="win rate">Win rate</span></span><span class="v">${a.total_trades ? wr + "%" : "No trades yet"}${a.total_trades ? `<small>${a.wins} of ${a.total_trades} trades</small>` : ""}</span></li>
      <li><span class="k">Ideas tested</span><span class="v">${DATA.research.tests}<small>${DATA.research.passed} passed</small></span></li>
    </ul>
    ${labRow()}
    <h2 class="sec">Latest <a href="#feed">See all</a></h2>
    ${latest.length ? `<div class="rows">${latest.map(f => feedItem(f, true)).join("")}</div>` : emptyFeed("all")}
  </div>`;
}
function homeEntrance() {
  const a = DATA.account, bal = $("#bal"), today = $("#today"), t = todayChange();
  if (!moving() || !bal) return;
  const o = {v: a.start}, d = {v: 0}, since = $("#since"), diff = a.balance - a.start;
  bal.innerHTML = balHTML(o.v); if (today) today.textContent = money(0, true); if (since) since.textContent = money(0, true);
  const tl = G.timeline({defaults: {ease: "power3.out"}, onComplete: () => { bal.innerHTML = balHTML(a.balance); if (today) today.textContent = money(t, true); if (since) since.textContent = money(diff, true); }});
  tl.from(".acct-head", {autoAlpha: 0, y: 6, duration: .35})
    .from(".bal", {autoAlpha: 0, y: 12, duration: .5}, "<.05")
    .to(o, {v: a.balance, duration: 1.15, onUpdate: () => bal.innerHTML = balHTML(o.v)}, "<")
    .from(".figs", {autoAlpha: 0, y: 6, duration: .4}, "<.15")
    .to(d, {v: 1, duration: .95, onUpdate: () => { if (today) today.textContent = money(t * d.v, true); if (since) since.textContent = money(diff * d.v, true); }}, "<");
  if ($("#rvr")) tl.fromTo("#rvr", {scaleX: 0}, {scaleX: 1, duration: 1.1, ease: "power2.inOut", transformOrigin: "0% 50%"}, "<.05");
  tl.from(".home-rest", {autoAlpha: 0, y: 10, duration: .5, clearProps: "transform,opacity,visibility"}, "-=.7");
  track(tl);
}

/* ---------- feed ---------- */
function botOf(id) { return DATA.bots.find(b => b.id === id); }
function feedItem(f, withDay) {
  const kind = f.kind === "research" && f.verdict === "pass" ? "promote" : f.kind;
  const amt = f.amount != null && f.kind !== "recap" ? `<div class="amt ${signCls(f.amount)}">${money(f.amount, true)}</div>` : "";
  const meta = withDay ? (f.dateonly ? dayKey(f.t) : `${dayKey(f.t)}, ${timeOf(f.t)}`) : (f.dateonly ? "" : timeOf(f.t));
  return `<div class="row k-${esc(f.kind)}">${glyph(kind)}
    <div class="body"><div class="ttl">${esc(plain(f.title))}</div>
    ${f.text ? `<div class="txt">${termify(esc(plain(f.text)))}</div>` : ""}
    ${f.detail ? `<div class="more">${termify(esc(plain(f.detail)))}</div>` : ""}
    ${meta ? `<div class="meta">${esc(meta)}</div>` : ""}</div>${amt}</div>`;
}
const GROUPS = {all: () => true, trades: f => ["win", "loss", "open", "recap", "halt"].includes(f.kind) && f.bot !== "MEME", research: f => ["research", "promote", "retire"].includes(f.kind), meme: f => f.bot === "MEME"};
function emptyFeed(k) {
  return k === "meme" ? `<div class="empty"><b>No memecoin trades yet.</b>The memecoin lab posts here once it starts paper trading.</div>`
    : `<div class="empty"><b>Nothing here yet.</b>New activity shows up here about 10 minutes after it happens.</div>`;
}
function feedList() {
  const items = DATA.feed.filter(GROUPS[FILTER]);
  if (!items.length) return emptyFeed(FILTER);
  let out = "", last = "", open = false;
  for (const f of items) {
    const d = dayKey(f.t);
    if (d !== last) { if (open) out += "</div>"; out += `<h3 class="day">${esc(d)}</h3><div class="rows">`; open = true; last = d; }
    out += feedItem(f, false);
  }
  return out + (open ? "</div>" : "");
}
function feed() {
  const opts = [["all", "Everything"], ["trades", "Trades"], ["research", "Experiments"], ["meme", "Memecoins"]];
  return `<h1 class="page-title">Feed</h1><p class="page-sub">Everything the bots did, newest first.</p>
  <div class="seg" role="group" aria-label="Filter the feed"><span class="thumb" aria-hidden="true"></span>${opts.map(([k, l]) => `<button type="button" data-f="${k}" aria-pressed="${FILTER === k}">${l}</button>`).join("")}</div>
  <div id="feedlist">${feedList()}</div>`;
}
function placeThumb(animate) {
  const seg = $(".seg"); if (!seg) return;
  const btn = seg.querySelector(`[data-f="${FILTER}"]`), th = seg.querySelector(".thumb");
  th.style.width = btn.offsetWidth + "px";
  if (animate && moving()) G.to(th, {x: btn.offsetLeft, duration: .34, ease: "power3.out"});
  else if (G) G.set(th, {x: btn.offsetLeft}); else th.style.transform = `translateX(${btn.offsetLeft}px)`;
}
function bindFeed() {
  placeThumb(false);
  $$("[data-f]").forEach(b => b.onclick = () => {
    if (FILTER === b.dataset.f) return;
    FILTER = b.dataset.f;
    $$("[data-f]").forEach(x => x.setAttribute("aria-pressed", x.dataset.f === FILTER));
    placeThumb(true);
    const list = $("#feedlist");
    if (!moving()) { list.innerHTML = feedList(); return; }
    G.killTweensOf(list);
    track(G.to(list, {autoAlpha: 0, duration: .1, ease: "power1.in", onComplete: () => {
      list.innerHTML = feedList();
      track(G.to(list, {autoAlpha: 1, duration: .22, ease: "power2.out", clearProps: "opacity,visibility"}));
    }}));
  });
}

/* ---------- lab (subview of Home: batch screens, badges, shelf, arena) ---------- */
const fmtN = n => (Number(n) || 0).toLocaleString("en-US");
const runName = id => String(id || "").replace(/^BATCH_SCREEN_/, "Batch screen ").replace(/_/g, " ");
const RUN_STATE = {finished: "Finished", running: "Running", stale: "No update for a while", idle: "Idle", locked: "Locked, not run yet"};
function labRow() {
  const L = DATA.lab; if (!L) return "";
  const surv = L.runs.reduce((a, r) => a + (r.survivors || 0), 0), ar = L.arena;
  const sub = `${fmtN(L.n_trials)} attempts so far, ${surv} survivor${surv === 1 ? "" : "s"}`;
  const ar_t = ar ? `${plain(ar.name)}: ${ar.n_trades ? `${ar.n_trades} trade${ar.n_trades === 1 ? "" : "s"}, ${fmtR(ar.totalR)}` : "0 trades yet"}` : "";
  return `<a class="labrow" href="#lab"><span class="lr-txt"><b>Lab</b><span>${esc(sub)}</span>${ar_t ? `<span>${esc(ar_t)}</span>` : ""}</span>${CHEV}</a>`;
}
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
  const back = `<a class="back" href="#home"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>Home</a>`;
  if (!L) return `${back}<h1 class="page-title">Lab</h1><div class="empty"><b>Nothing to show yet.</b>Lab numbers arrive with the next desk update.</div>`;
  const pg = L.progress || {}, recent = pg.recent || [];
  const freshTxt = pg.present ? (pg.stale ? "Live progress hasn't updated for a while" : pg.updated_at ? "Live progress updated " + ago(pg.updated_at) : "") : "";
  return `${back}<h1 class="page-title">Lab</h1><p class="page-sub">Every idea the desk tried, and what is left standing. Most ideas fail. That is normal.</p>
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

/* ---------- bots ---------- */
function botCard(b) {
  const pnl = `<div class="rec"><b class="${signCls(b.pnl)}">${money(b.pnl, true)}</b><span>${b.kind === "meme" ? "Paper profit" : "Profit"}</span></div>`;
  const rec = b.kind === "research"
    ? `<div class="rec"><b>${b.tests}</b><span>Ideas tested</span></div><div class="rec"><b>${b.passed}</b><span>Passed</span></div>`
    : `<div class="rec"><b>${b.trades}</b><span>Trades</span></div><div class="rec"><b>${b.wins}${MINUS}${b.losses}</b><span>Won, lost</span></div>${pnl}${b.trades ? `<div class="rec"><b>${fmtR(b.totalR)}</b><span class="term" data-t="r">Total R</span></div>` : ""}`;
  const state = {running: "Running", retired: "Retired", building: "Being built"}[b.status] || esc(b.status);
  const ts = b.test_score;
  const test = ts ? `<div class="note">Screen result: ${ts.trades} past trades, ${ts.win_rate}% won, ${fmtR(ts.avgR)} per trade.</div>` : "";
  const name = plain(b.name), code = String(b.id).replace(/^FWD:/, "");
  return `<article class="bot">
    <div class="bot-head"><div><div class="name">${esc(name)}</div>${code !== name && b.kind === "lab" ? `<div class="code">${esc(code)}</div>` : ""}</div><span class="state ${esc(b.status)}">${state}</span></div>
    ${b.role ? `<div class="role">${esc(plain(b.role))}</div>` : ""}
    ${b.desc ? `<p>${termify(esc(plain(b.desc)))}</p>` : ""}
    ${b.status_note ? `<div class="note">${termify(esc(plain(b.status_note)))}</div>` : ""}${test}
    <div class="recs">${rec}</div></article>`;
}
function bots() {
  const active = DATA.bots.filter(b => b.status !== "retired"), retired = DATA.bots.filter(b => b.status === "retired");
  return `<h1 class="page-title">Bots</h1><p class="page-sub">Running, in testing, and retired.</p>
    <div>${active.map(botCard).join("")}</div>
    ${retired.length ? `<h2 class="sec">Retired</h2><div class="bots-retired">${retired.map(botCard).join("")}</div>` : ""}`;
}

/* ---------- learn ---------- */
function learn() {
  return `<h1 class="page-title">Learn</h1><p class="page-sub">Tap any dotted word in the app, like <span class="term" data-t="stop loss">stop loss</span>, to see what it means.</p>
  <dl class="gloss">${GLOSS.map(([w, d]) => `<div><dt>${esc(w[0].toUpperCase() + w.slice(1))}</dt><dd>${esc(d)}</dd></div>`).join("")}</dl>
  <h2 class="sec">How the desk works</h2>
  <ol class="steps">
    <li>Research tests new ideas on past prices every hour.</li>
    <li>Ideas that pass move to the lab and trade the demo account with tiny bets.</li>
    <li>Lab bots that lose too much, or show no edge after 30 trades, retire on their own.</li>
    <li>Real money needs your explicit go-ahead. This app can't switch to it.</li>
  </ol>
  <button class="linkrow" id="settings" type="button"><span>Settings</span>${CHEV}</button>
  <p class="foot">Desk Buddy is read-only. It can't buy, sell or move money.<br>Days and times are Pacific time, the desk's clock.</p>`;
}

/* ---------- skeleton (shown while the saved key decrypts the desk) ---------- */
function skeleton() {
  const row = `<div class="sk-row"><span class="sk sk-dot"></span><span class="sk sk-line"></span><span class="sk sk-line s"></span></div>`;
  return `<div class="sk-wrap" aria-busy="true" aria-label="Loading the desk">
    <span class="sk sk-badge"></span><span class="sk sk-bal"></span>
    <div class="sk-figs"><span class="sk sk-fig"></span><span class="sk sk-fig"></span></div>
    <span class="sk sk-chart"></span><span class="sk sk-ctl"></span>
    <div style="margin-top:36px">${row}${row}${row}</div></div>`;
}
let BOOTING = false;

/* ---------- lock ---------- */
function lockScreen() {
  if (!ENVELOPE) return `<div class="lockwrap"><div class="lockico">${LOCK}</div>
    <h1>Can't reach the desk</h1><p>No connection, and no saved copy on this phone yet. Connect to the internet and try again.</p>
    <button class="btn" id="retry" type="button">Try again</button></div>`;
  return `<div class="lockwrap"><div class="lockico">${LOCK}</div>
    <h1>Locked</h1><p>Enter your passcode.</p>
    <label class="sr" for="code">Passcode</label>
    <input id="code" class="field" type="text" inputmode="text" autocapitalize="none" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Passcode" enterkeyhint="go">
    <p id="lockerr" class="err" role="alert"></p>
    <button class="btn" id="unlock" type="button">Unlock</button>
    <p class="fine">Stays unlocked on this phone until you lock it.</p></div>`;
}
function bindLock() {
  const retry = $("#retry"); if (retry) { retry.onclick = () => { retry.disabled = true; retry.textContent = "Trying"; load(); }; return; }
  const go = async () => {
    const btn = $("#unlock"), err = $("#lockerr"), code = $("#code");
    if (!code.value.trim()) { err.textContent = "Type the passcode first."; return; }
    btn.disabled = true; btn.textContent = "Unlocking…"; err.textContent = "";
    try { await tryUnlock(code.value); }
    catch (e) {
      err.textContent = "That passcode didn't work. Check the spelling and try again.";
      btn.disabled = false; btn.textContent = "Unlock";
      if (moving()) G.fromTo(code, {x: 0}, {keyframes: {x: [0, -8, 7, -5, 3, 0]}, duration: .42, ease: "power1.out"});
      code.select();
    }
  };
  $("#unlock").onclick = go;
  $("#code").onkeydown = e => { if (e.key === "Enter") go(); };
  setTimeout(() => { const c = $("#code"); if (c) c.focus(); }, 250);
}

/* ---------- tab indicator: one hairline that slides to the active tab ---------- */
function placeInd(animate) {
  const nav = $(".tabs"); if (!nav) return;
  let ind = nav.querySelector(".ind");
  if (!ind) { ind = document.createElement("span"); ind.className = "ind"; ind.setAttribute("aria-hidden", "true"); nav.appendChild(ind); }
  const a = nav.querySelector('a[aria-current="page"]') || nav.querySelector('a[data-tab="home"]');
  const x = a.offsetLeft + (a.offsetWidth - 28) / 2;
  if (!animate) { ind.style.transition = "none"; ind.style.transform = `translateX(${x}px)`; void ind.offsetWidth; ind.style.transition = ""; }
  else ind.style.transform = `translateX(${x}px)`;
  ind.style.opacity = 1;
}
window.addEventListener("resize", () => placeInd(false));

/* ---------- render + transitions ---------- */
function render(opts = {}) {
  const view = $("#view");
  const route = (location.hash || "#home").slice(1);
  const tab = TABS.includes(route) || route === "lab" ? route : "home";   // lab is a subview of Home, not a fifth tab
  const navTab = tab === "lab" ? "home" : tab;
  $$(".tabs a").forEach(a => a.dataset.tab === navTab ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  document.body.classList.toggle("locked", !UNLOCKED);
  if (UNLOCKED) placeInd(!!opts.dir && moving());
  document.body.classList.toggle("live", !!(UNLOCKED && DATA && DATA.account && DATA.account.mode === "LIVE"));
  const paint = () => {
    killView();
    if (!UNLOCKED || !DATA) { view.innerHTML = lockScreen(); bindLock(); CUR_TAB = null; return; }
    view.innerHTML = ({home, feed, bots, learn, lab}[tab])();
    CUR_TAB = tab;
    if (tab === "home") { bindChart(); const ctl = $("#ctl"); if (ctl) ctl.onclick = e => { if (!e.target.closest(".term")) flip(); }; if (ENTRANCE) { ENTRANCE = false; homeEntrance(); } }
    if (tab === "feed") bindFeed();
    if (tab === "lab") bindLab();
    const st = $("#settings"); if (st) st.onclick = () => settings();
  };
  if (!moving() || !view.childElementCount || !(opts.dir || opts.fade)) { paint(); return; }
  G.killTweensOf(view);
  const dx = opts.dir ? 14 * Math.sign(opts.dir) : 0, dy = opts.fade ? 8 : 0;
  G.to(view, {autoAlpha: 0, x: -dx, y: -dy / 2, duration: .14, ease: "power1.in", onComplete: () => {
    paint();
    const skipIn = opts.fade && UNLOCKED && CUR_TAB === "home" && VIEW_TWEENS.length; // entrance timeline handles it
    if (skipIn) G.set(view, {autoAlpha: 1, x: 0, y: 0, clearProps: "transform,opacity,visibility"});
    else G.fromTo(view, {autoAlpha: 0, x: dx, y: dy}, {autoAlpha: 1, x: 0, y: 0, duration: .3, ease: "power3.out", clearProps: "transform,opacity,visibility"});
  }});
}

/* ---------- sheets (dialog: focus trapped, page behind is inert, Escape closes) ---------- */
const focusables = root => Array.from(root.querySelectorAll('button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'));
function setInert(on) { [".top", "#view", ".tabs"].forEach(s => { const el = $(s); if (el) el.inert = on; }); }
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
function settings(note) {
  const has = !!localStorage.getItem(TOKEN_KEY);
  const bg = sheet(`<h2 id="sh-t">Settings</h2>
    ${note ? `<p class="desc">${esc(note)}</p>` : ""}
    <button class="btn danger" id="locknow" type="button">Lock Desk Buddy</button>
    <p class="small muted">Hides the desk on this phone until the passcode is entered again.</p>
    <hr>
    <h2 style="font-size:1.125rem">Switch key</h2>
    <p>The switch needs a GitHub key so only you can flip it. The key is stored on this phone only.</p>
    <ol class="steps-small">
      <li>GitHub, Settings, Developer settings, Fine-grained tokens, Generate new token.</li>
      <li>Repository access: only <b>${REPO}</b>.</li>
      <li>Permissions: <b>Contents, read and write</b>. Nothing else.</li>
    </ol>
    <label class="sr" for="tok">Switch key</label>
    <input id="tok" class="field" type="password" autocomplete="off" placeholder="${has ? "Key saved. Paste a new one to replace it." : "Paste key"}">
    <button class="btn" id="save" type="button">Save key</button>${has ? `<button class="btn quiet" id="forget" type="button">Remove key</button>` : ""}
    <button class="btn outline" id="close" type="button">Close</button>`);
  bg.querySelector("#locknow").onclick = async () => { await bg.close(); lockApp(); };
  bg.querySelector("#save").onclick = async () => {
    const v = bg.querySelector("#tok").value.trim();
    if (!v) { bg.querySelector("#tok").focus(); return; }
    localStorage.setItem(TOKEN_KEY, v); await bg.close(); loadSwitch();
  };
  const fg = bg.querySelector("#forget"); if (fg) fg.onclick = async () => { localStorage.removeItem(TOKEN_KEY); await bg.close(); };
  bg.querySelector("#close").onclick = () => bg.close();
}
function flip() {
  const tok = localStorage.getItem(TOKEN_KEY);
  if (!tok) return settings("Add a switch key below to use the switch.");
  const on = switchOn();
  const bg = sheet(on
    ? `<h2 id="sh-t">Pause new trades?</h2><p class="desc">Bots stop opening <b>new</b> trades. Open trades keep their stop and target and close normally. Takes effect within about 15 minutes.</p><div class="acts"><button class="btn" id="yes" type="button">Pause new trades</button><button class="btn quiet" id="no" type="button">Cancel</button></div>`
    : `<h2 id="sh-t">Allow new trades?</h2><p class="desc">Bots can open trades again, under the usual safety rules. This never switches to real money.</p><div class="acts"><button class="btn" id="yes" type="button">Allow new trades</button><button class="btn quiet" id="no" type="button">Cancel</button></div>`);
  bg.querySelector("#no").onclick = () => bg.close();
  const yes = bg.querySelector("#yes");
  yes.onclick = async () => {
    yes.disabled = true; yes.textContent = "Saving…";
    const old = bg.querySelector(".err"); if (old) old.remove();
    try { await writeSwitch(tok, on ? "off" : "on"); await bg.close(); await loadSwitch(); }
    catch (e) {
      yes.disabled = false; yes.textContent = on ? "Pause new trades" : "Allow new trades";
      bg.querySelector(".acts").insertAdjacentHTML("beforeend", `<p class="err" role="alert">${esc(e.message)}</p>`);
    }
  };
}
async function writeSwitch(tok, entries) {
  const url = `https://api.github.com/repos/${REPO}/contents/${SWITCH_PATH}`, h = {Authorization: "Bearer " + tok, Accept: "application/vnd.github+json"};
  let cur;
  try { cur = await fetch(url, {headers: h, cache: "no-store"}); }
  catch (e) { throw new Error("Couldn't save: no connection. Try again when you're online."); }
  const sha = cur.ok ? (await cur.json()).sha : undefined;
  const body = {entries, changed_utc: new Date().toISOString(), by: "Desk Buddy app",
    note: "entries=off pauses NEW entries only. Never closes trades, never changes paper/live, never clears HALT_PAPER."};
  const r = await fetch(url, {method: "PUT", headers: h, body: JSON.stringify({message: `switch: entries ${entries}`, content: btoa(JSON.stringify(body, null, 2) + "\n"), sha})});
  if (!r.ok) {
    const why = r.status === 401 ? "GitHub rejected the key. Paste a fresh one in Settings."
      : r.status === 403 || r.status === 404 ? `The key can't write to ${REPO}. Give it Contents read and write on that repo.`
      : `GitHub returned ${r.status}. Try again in a minute.`;
    throw new Error("Couldn't save. " + why);
  }
}

/* ---------- boot ---------- */
window.addEventListener("hashchange", () => {
  const next = (location.hash || "#home").slice(1);
  const dir = next === "lab" || CUR_TAB === "lab" ? 0 : TABS.indexOf(next) - TABS.indexOf(CUR_TAB);
  $("#tip").hidden = true;
  render({dir: CUR_TAB && dir ? dir : 0, fade: !dir});
  scrollTo(0, 0);
});
$("#gear").onclick = () => settings();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
if (localStorage.getItem(KEY_STORE)) {
  BOOTING = true; document.body.classList.remove("locked");
  $("#view").innerHTML = skeleton(); $("#fresh").textContent = "";
  placeInd(false);
}
load(); setInterval(load, 5 * 60 * 1000);
setInterval(() => { if (UNLOCKED) setFresh(); }, 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
