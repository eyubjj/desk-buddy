/* Desk Buddy: read-only trading desk viewer + one pause switch. No trading buttons. */
const REPO = "eyubjj/desk-buddy";             // public app repo; holds only the encrypted site + the switch file
const SWITCH_PATH = "control/desk_switch.json";
const TOKEN_KEY = "deskbuddy_token";
const KEY_STORE = "deskbuddy_key";            // raw AES key, local to this phone
const KDF_STORE = "deskbuddy_kdf";
let DATA = null, SWITCH = null, FILTER = "all", ENVELOPE = null, UNLOCKED = false;

const GLOSS = [
  ["paper trade", "📝", "A pretend trade with fake (demo) money. Real prices, zero real risk. It's practice."],
  ["pip", "🔬", "The tiniest step a currency price usually moves, like 1 cent for a dollar price."],
  ["stop loss", "🛟", "A safety exit set before the trade. If price goes the wrong way to this spot, the bot gets out so the loss stays small."],
  ["profit target", "🎯", "The spot where the bot takes its win and leaves."],
  ["R", "📏", "R = the amount the bot risked on a trade. +2R means it won double what it risked; −1R means it lost exactly what it risked."],
  ["win rate", "🏆", "Out of every 10 trades, how many were winners. 6/10 = 60%."],
  ["spread", "🎟️", "The broker's small fee on every trade (difference between buy and sell price). Many tiny trades = many fees."],
  ["edge", "🗡️", "A real, repeatable advantage: a rule that wins more than it loses over many trades, after fees."],
  ["backtest", "⏪", "Testing an idea on old prices to see how it would have done."],
  ["live lab", "🔬", "Ideas that passed the backtest get tried on the demo account with tiny bets to prove they still work today."],
  ["drawdown", "📉", "How far the account has dropped from its highest point."],
  ["safety brake", "🛑", "If the account drops 2% in a day, all bots stop opening trades until tomorrow."],
];
const TERMS = {}; GLOSS.forEach(([w, e, d]) => TERMS[w.toLowerCase()] = `${e} ${d}`);

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const fmt$ = (v, sign) => (sign ? (v > 0 ? "+" : v < 0 ? "−" : "") : (v < 0 ? "−" : "")) + "$" + Math.abs(v).toLocaleString(undefined, {minimumFractionDigits: Math.abs(v) < 100 ? 2 : 0, maximumFractionDigits: 2});
function ago(t) {
  const s = (Date.now() - new Date(t)) / 1000;
  if (s < 90) return "just now"; if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " h ago"; return Math.round(s / 86400) + " days ago";
}
const when = t => new Date(t).toLocaleString([], {weekday: "short", hour: "numeric", minute: "2-digit"});
const dayKey = t => new Date(t).toLocaleDateString([], {weekday: "long", month: "short", day: "numeric"});
function termify(html) {
  return html.replace(/\b(stop loss|profit target|win rate|spread|paper trade|live lab|safety brake|backtest|drawdown|edge|pip)\b/gi,
    m => `<span class="term" data-t="${esc(m.toLowerCase())}">${m}</span>`)
    .replace(/([+−-]?\d+(?:\.\d+)?R)\b/g, `<span class="term" data-t="r">$1</span>`);
}
document.addEventListener("click", e => {
  const t = e.target.closest(".term"), tip = $("#tip");
  if (t) { tip.textContent = TERMS[t.dataset.t] || ""; tip.hidden = false; clearTimeout(tip._t); tip._t = setTimeout(() => tip.hidden = true, 6000); e.stopPropagation(); }
  else tip.hidden = true;
});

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
  DATA = null; UNLOCKED = false;
  render();
}
async function tryUnlock(pass) {
  const key = await deriveKey(pass, ENVELOPE.salt, ENVELOPE.iter);
  const data = await decryptWith(key);
  await rememberKey(key);
  DATA = data; UNLOCKED = true;
  localStorage.removeItem("deskbuddy_data");
  $("#fresh").classList.remove("off");
  $("#fresh").textContent = "🔄 updated " + ago(DATA.generated_utc);
  render();
  loadSwitch();
}

async function load() {
  localStorage.removeItem("deskbuddy_data");
  let offline = false;
  try {
    const r = await fetch("data.json?t=" + Date.now(), {cache: "no-store"});
    if (!r.ok) throw new Error("data " + r.status);
    ENVELOPE = await r.json();
    if (!ENVELOPE || !ENVELOPE.ct) throw new Error("bad envelope");
    $("#fresh").classList.remove("off");
  } catch (e) {
    offline = true;
    // service worker may have the ciphertext cached under data.json
    try {
      const r = await fetch("data.json", {cache: "force-cache"});
      ENVELOPE = await r.json();
      if (!ENVELOPE || !ENVELOPE.ct) ENVELOPE = null;
    } catch (e2) { ENVELOPE = ENVELOPE || null; }
  }
  if (!ENVELOPE) { UNLOCKED = false; DATA = null; render(); return; }
  try {
    const key = await importStoredKey();
    if (key) {
      DATA = await decryptWith(key);
      UNLOCKED = true;
      $("#fresh").classList.toggle("off", offline);
      $("#fresh").textContent = (offline ? "📴 offline · " : "🔄 ") + "updated " + ago(DATA.generated_utc);
      render();
      if (!offline) loadSwitch();
      return;
    }
  } catch (e) {
    localStorage.removeItem(KEY_STORE);
    localStorage.removeItem(KDF_STORE);
  }
  UNLOCKED = false; DATA = null; render();
}

function lockScreen(err) {
  return `<div class="lockwrap"><div class="card lavender lockcard">
    <div class="lockico">🔒</div>
    <h2>Psst, this desk is private</h2>
    <p>Type your secret words to peek inside. They're four little words and a number.</p>
    <input id="code" type="text" inputmode="text" autocapitalize="none" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="word-word-word-word-00">
    <p id="lockerr" class="small" style="color:var(--red);min-height:1.2em">${err ? esc(err) : ""}</p>
    <button class="btn" id="unlock">Unlock</button>
    <p class="small muted">It stays unlocked on this phone until you tap Lock in Settings.</p>
  </div></div>`;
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
    }
  } catch (e) { SWITCH = DATA && DATA.switch ? DATA.switch : null; }
  if ((location.hash || "#home") === "#home") render();
}

function chart(eq) {
  if (!eq || eq.length < 2) return `<div class="empty small">The chart grows after the first trades close 🌱</div>`;
  const W = 340, H = 150, P = 8, vs = eq.map(p => p.v), lo = Math.min(...vs), hi = Math.max(...vs), span = (hi - lo) || 1;
  const x = i => P + i * (W - 2 * P) / (eq.length - 1), y = v => P + (H - 2 * P) * (1 - (v - lo) / span);
  const line = eq.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  const up = vs[vs.length - 1] >= vs[0], col = up ? "#12A66A" : "#E5486B";
  const base = y(eq[0].v);
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="balance chart">
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".35"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
    <line x1="${P}" x2="${W - P}" y1="${base}" y2="${base}" stroke="#B9B3D6" stroke-dasharray="4 5"/>
    <path d="${line}L${x(eq.length - 1)},${H}L${x(0)},${H}Z" fill="url(#g)"/>
    <path d="${line}" fill="none" stroke="${col}" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(eq.length - 1)}" cy="${y(vs[vs.length - 1])}" r="6" fill="#fff" stroke="${col}" stroke-width="3"/></svg>`;
}

function todayChange() {
  const today = new Date().toDateString();
  return DATA.feed.filter(f => (f.kind === "win" || f.kind === "loss") && f.bot !== "MEME" && f.amount != null && new Date(f.t).toDateString() === today)
    .reduce((a, f) => a + f.amount, 0);
}

function switchCard() {
  const on = !SWITCH || String(SWITCH.entries || "on").toLowerCase() !== "off";
  const known = SWITCH !== null;
  return `<div class="card ${on ? "mint" : "lemon"} switch-card">
    <div style="font-size:34px">${on ? "🟢" : "⏸️"}</div>
    <div class="txt"><b>${on ? "Bots are allowed to trade" : "Paused: no new trades"}</b>
      <div class="small muted">${on ? "Flip off to stop NEW trades. Open trades keep their safety exits." : "Bots won't open new trades. Open trades still close normally."}
      ${known ? "" : " (couldn't check right now)"}</div></div>
    <button class="toggle ${on ? "on" : ""}" id="sw" aria-label="trading switch"></button></div>`;
}

function home() {
  const a = DATA.account, live = a.mode === "LIVE", t = todayChange(), last = a.last_day;
  const diff = a.balance - a.start, s = DATA.streak;
  const running = DATA.bots.filter(b => b.status === "running" && b.kind !== "research");
  const streakTxt = !s.type ? "No trades yet" : s.type === "win" ? `${s.n} win${s.n > 1 ? "s" : ""} in a row` : `${s.n} loss${s.n > 1 ? "es" : ""} in a row`;
  const lastTxt = last ? `Last trading day (${new Date(last.date + "T12:00").toLocaleDateString([], {weekday: "short", month: "short", day: "numeric"})}): <b>${fmt$(last.change, true)}</b>` : "";
  return `
  <div class="card hero">
    <span class="badge ${live ? "live" : "paper"}">${live ? "💵 LIVE · REAL MONEY" : "🧪 PAPER · PRETEND MONEY"}</span>
    <div class="label" style="margin-top:34px">${live ? "Real account" : "Practice account"}</div>
    <div class="big">${fmt$(a.balance)}</div>
    <span class="chip ${t > 0 ? "up" : t < 0 ? "down" : ""}">${t > 0 ? "📈" : t < 0 ? "📉" : "😴"} Today ${fmt$(t, true)}</span>
    <span class="chip">${diff >= 0 ? "⬆️" : "⬇️"} ${fmt$(diff, true)} since start</span>
    <div class="small" style="margin-top:10px;opacity:.95">${lastTxt}</div>
  </div>
  ${switchCard()}
  <div class="card status">
    <div class="face">${running.length ? "👀" : "😴"}</div>
    <div><b><span class="pulse"></span>${running.length} bot${running.length === 1 ? "" : "s"} watching the market</b>
    <div class="small muted">${running.map(b => b.emoji + " " + esc(b.name)).join(" · ") || "Everyone's resting"}</div></div>
  </div>
  <div class="grid">
    <div class="card stat ${s.type === "loss" ? "rose" : "mint"}"><div class="emoji">${s.type === "loss" ? "🧊" : "🔥"}</div><div class="num">${s.n || 0}</div><div class="cap">${streakTxt}</div></div>
    <div class="card stat sky"><div class="emoji">🎯</div><div class="num">${a.total_trades ? Math.round(100 * a.wins / a.total_trades) : 0}%</div><div class="cap"><span class="term" data-t="win rate">Win rate</span> (${a.wins}/${a.total_trades})</div></div>
    <div class="card stat lavender"><div class="emoji">🧪</div><div class="num">${DATA.research.tests}</div><div class="cap">Ideas tested · ${DATA.research.passed} passed</div></div>
    <div class="card stat peach"><div class="emoji">📂</div><div class="num">${a.open}</div><div class="cap">Trades open now</div></div>
  </div>
  <div class="card chart"><b>💰 Account balance over time</b><div class="small muted">Dashed line = where we started</div>${chart(a.equity)}</div>
  <h2>Latest</h2>${DATA.feed.slice(0, 4).map(feedItem).join("")}
  <button class="btn ghost" onclick="location.hash='#feed'">See everything →</button>`;
}

function botOf(id) { return DATA.bots.find(b => b.id === id); }
function feedItem(f) {
  const b = botOf(f.bot), ico = {win: "🎉", loss: "😕", open: "🎬", halt: "🛑", research: "🧪", promote: "🎓", recap: "📊", hello: "👋", check: "🔍", retire: "👋"}[f.kind] || "•";
  const amt = f.amount != null && f.kind !== "recap" ? `<div class="amt ${f.amount >= 0 ? "up" : "down"}">${fmt$(f.amount, true)}</div>` : "";
  return `<div class="card feed-item k-${f.kind}"><div class="ico">${b && (f.kind === "open") ? b.emoji : ico}</div>
    <div class="body"><div class="when">${f.dateonly ? new Date(f.t).toLocaleDateString([], {weekday: "short"}) : when(f.t)}${b ? " · " + esc(b.name) : ""}</div>
    <div class="ttl">${esc(f.title.replace(/^\S+\s/, m => /\p{Extended_Pictographic}/u.test(m) ? "" : m))}</div>
    <div>${termify(esc(f.text))}</div>${f.detail ? `<div class="more">${termify(esc(f.detail))}</div>` : ""}</div>${amt}</div>`;
}
function feed() {
  const groups = {all: () => true, trades: f => ["win", "loss", "open", "recap", "halt"].includes(f.kind), research: f => ["research", "promote", "retire"].includes(f.kind), meme: f => f.bot === "MEME"};
  const items = DATA.feed.filter(groups[FILTER]);
  let out = `<h2>📰 What the bots did</h2><div class="filters">${[["all", "✨ Everything"], ["trades", "💸 Trades"], ["research", "🧪 Experiments"], ["meme", "🐸 Memecoins"]]
    .map(([k, l]) => `<button class="${FILTER === k ? "sel" : ""}" data-f="${k}">${l}</button>`).join("")}</div>`;
  let last = "";
  for (const f of items) { const d = dayKey(f.t); if (d !== last) { out += `<div class="day">${d}</div>`; last = d; } out += feedItem(f); }
  if (!items.length) out += `<div class="empty"><div class="e">🌱</div>Nothing here yet. Check back soon!</div>`;
  return out;
}
function bots() {
  const card = b => {
    const rec = b.kind === "research"
      ? `<div><b>${b.tests}</b>ideas tested</div><div><b>${b.passed}</b>passed ✅</div>`
      : `<div><b>${b.trades}</b>trades</div><div><b>${b.wins}–${b.losses}</b>wins–losses</div><div><b style="color:${b.pnl >= 0 ? "var(--green)" : "var(--red)"}">${fmt$(b.pnl, true)}</b>${b.kind === "meme" ? "pretend profit" : "profit"}</div>${b.trades ? `<div><b>${b.totalR > 0 ? "+" : ""}${b.totalR}R</b><span class="term" data-t="r">total R</span></div>` : ""}`;
    const pill = {running: "🟢 Working", retired: "💤 Retired", building: "🛠️ Being built"}[b.status] || b.status;
    const test = b.test_score ? `<div class="more">Practice test: ${b.test_score.trades} old-price trades, ${b.test_score.win_rate}% wins, ${b.test_score.avgR > 0 ? "+" : ""}${b.test_score.avgR}R per trade.</div>` : "";
    return `<div class="card ${b.color} ${b.status === "retired" ? "retired-card" : ""}"><div class="bot"><div class="avatar">${b.emoji}</div><div>
      <div class="name">${esc(b.name)}</div><div class="role">${esc(b.role)}</div><span class="pill ${b.status}">${pill}</span></div></div>
      <p style="margin:12px 0 0">${termify(esc(b.desc))}</p>${b.status_note ? `<div class="more">${esc(b.status_note)}</div>` : ""}${test}
      <div class="record">${rec}</div></div>`;
  };
  return `<h2>🤖 Meet the team</h2>` + DATA.bots.map(card).join("");
}
function learn() {
  return `<h2>📚 Words, made easy</h2><div class="card lavender"><dl class="gloss">${GLOSS.map(([w, e, d]) => `<dt>${e} ${w[0].toUpperCase() + w.slice(1)}</dt><dd>${d}</dd>`).join("")}</dl></div>
  <div class="card mint"><b>🧠 How the desk works</b><ol class="steps">
   <li>🧪 Professor Lab tests ideas on old prices every hour.</li><li>🎓 Good ones graduate to the live lab and make tiny practice trades.</li>
   <li>📊 If they keep winning for 30+ trades, they get bigger. If not, they retire.</li><li>💵 Real money only after you say so, and after lots of proof.</li></ol></div>
  <div class="card sky"><b>👆 Tip</b><p style="margin:6px 0 0">Tap any <span class="term" data-t="stop loss">underlined word</span> to see what it means.</p></div>
  <button class="btn ghost" id="settings">⚙️ Settings (switch key)</button>
  <p class="small muted" style="text-align:center">Desk Buddy is read-only. It can't buy, sell or move money.</p>`;
}

function render() {
  const tab = (location.hash || "#home").slice(1);
  document.querySelectorAll(".tabs a").forEach(a => a.classList.toggle("sel", a.dataset.tab === tab));
  document.body.classList.toggle("locked", !UNLOCKED);
  if (!UNLOCKED) {
    $("#fresh").textContent = ENVELOPE ? "🔒 locked" : "couldn't load";
    $("#view").innerHTML = lockScreen();
    const go = async () => {
      const btn = $("#unlock"), err = $("#lockerr");
      btn.disabled = true; btn.textContent = "Checking…";
      try { await tryUnlock($("#code").value); }
      catch (e) { err.textContent = "That code didn't work. Try again?"; btn.disabled = false; btn.textContent = "Unlock"; }
    };
    $("#unlock").onclick = go;
    $("#code").onkeydown = e => { if (e.key === "Enter") go(); };
    setTimeout(() => { const c = $("#code"); if (c) c.focus(); }, 200);
    return;
  }
  if (!DATA) { $("#view").innerHTML = `<div class="empty"><div class="e">🚀</div>Loading your desk…</div>`; return; }
  $("#view").innerHTML = ({home, feed, bots, learn}[tab] || home)();
  document.querySelectorAll("[data-f]").forEach(b => b.onclick = () => { FILTER = b.dataset.f; render(); });
  const sw = $("#sw"); if (sw) sw.onclick = flip;
  const st = $("#settings"); if (st) st.onclick = settings;
}

function sheet(html) {
  const bg = document.createElement("div"); bg.className = "sheet-bg"; bg.innerHTML = `<div class="sheet">${html}</div>`;
  bg.onclick = e => { if (e.target === bg) bg.remove(); }; document.body.appendChild(bg); return bg;
}
function settings() {
  const has = !!localStorage.getItem(TOKEN_KEY);
  const bg = sheet(`<h2 style="margin-top:0">⚙️ Settings</h2>
    <button class="btn red" id="locknow">🔒 Lock this phone</button>
    <p class="small muted">Hides the desk on this phone until the secret words are typed again.</p>
    <hr style="border:0;border-top:1px solid #E2DDF2;margin:18px 0">
    <b>Switch key</b>
    <p>The on/off switch needs a key so only you can flip it. It's saved only on this phone.</p>
    <p class="small muted">GitHub → Settings → Developer settings → Fine-grained tokens → Generate. Repository access: <b>only ${REPO}</b>. Permission: <b>Contents: Read and write</b>. Nothing else.</p>
    <input id="tok" type="password" autocomplete="off" placeholder="${has ? "Key saved ✅ (paste to replace)" : "Paste key here"}">
    <button class="btn" id="save">Save key</button>${has ? `<button class="btn ghost" id="forget">Forget key</button>` : ""}
    <button class="btn ghost" id="close">Close</button>`);
  bg.querySelector("#locknow").onclick = () => { bg.remove(); lockApp(); };
  bg.querySelector("#save").onclick = () => { const v = bg.querySelector("#tok").value.trim(); if (v) localStorage.setItem(TOKEN_KEY, v); bg.remove(); loadSwitch(); };
  const fg = bg.querySelector("#forget"); if (fg) fg.onclick = () => { localStorage.removeItem(TOKEN_KEY); bg.remove(); };
  bg.querySelector("#close").onclick = () => bg.remove();
}
function flip() {
  const tok = localStorage.getItem(TOKEN_KEY);
  if (!tok) return settings();
  const on = !SWITCH || String(SWITCH.entries || "on").toLowerCase() !== "off";
  const bg = sheet(on
    ? `<h2 style="margin-top:0">⏸️ Pause new trades?</h2><p>Bots stop opening <b>new</b> trades. Trades already open keep their safety exits and close normally. Your PC picks this up within about 15 minutes.</p><button class="btn red" id="yes">Pause new trades</button><button class="btn ghost" id="no">Cancel</button>`
    : `<h2 style="margin-top:0">▶️ Let bots trade again?</h2><p>Bots can open new trades again (all the normal safety rules still apply). This never switches to real money.</p><button class="btn" id="yes">Turn back on</button><button class="btn ghost" id="no">Cancel</button>`);
  bg.querySelector("#no").onclick = () => bg.remove();
  bg.querySelector("#yes").onclick = async () => {
    bg.querySelector("#yes").textContent = "Saving…";
    try { await writeSwitch(tok, on ? "off" : "on"); bg.remove(); await loadSwitch(); }
    catch (e) { bg.querySelector(".sheet").insertAdjacentHTML("beforeend", `<p style="color:var(--red)">Couldn't save (${esc(e.message)}). Check the key in Settings.</p>`); }
  };
}
async function writeSwitch(tok, entries) {
  const url = `https://api.github.com/repos/${REPO}/contents/${SWITCH_PATH}`, h = {Authorization: "Bearer " + tok, Accept: "application/vnd.github+json"};
  const cur = await fetch(url, {headers: h, cache: "no-store"});
  const sha = cur.ok ? (await cur.json()).sha : undefined;
  const body = {entries, changed_utc: new Date().toISOString(), by: "Desk Buddy app",
    note: "entries=off pauses NEW entries only. Never closes trades, never changes paper/live, never clears HALT_PAPER."};
  const r = await fetch(url, {method: "PUT", headers: h, body: JSON.stringify({message: `switch: entries ${entries}`, content: btoa(JSON.stringify(body, null, 2) + "\n"), sha})});
  if (!r.ok) throw new Error("GitHub said " + r.status);
}

window.addEventListener("hashchange", () => { render(); scrollTo(0, 0); });
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
load(); setInterval(load, 5 * 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
