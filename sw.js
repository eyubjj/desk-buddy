// Desk Buddy service worker: app shell cached. data.json is AES-GCM ciphertext
// (network-first, offline fallback). Decryption happens in the page only; nothing
// decrypted is ever written to this cache.
const CACHE = "deskbuddy-1efb4eb34f";
const SHELL = ["./", "index.html", "styles.css", "app.js", "manifest.webmanifest", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
  "icons/icon-maskable-192.png", "icons/icon-maskable-512.png",
  "vendor/gsap.min.js", "fonts/mona-sans-latin-standard-normal.woff2"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.endsWith("data.json")) {
    e.respondWith(fetch(e.request, {cache: "no-store"}).then(r => {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put("data.json", copy));
      return r;
    }).catch(() => caches.match("data.json").then(hit => hit && hit.text().then(body =>
      // same ciphertext, flagged so the page can say "Offline" instead of "Updated"
      new Response(body, {status: 200, headers: {"Content-Type": "application/json", "X-Desk-Offline": "1"}})))));
    return;
  }
  e.respondWith(caches.match(e.request, {ignoreSearch: true}).then(hit => hit || fetch(e.request).then(r => {
    const copy = r.clone();
    caches.open(CACHE).then(c => c.put(e.request, copy));
    return r;
  })).catch(() => caches.match("index.html")));
});
