/*
 * Service worker : fonctionnement hors ligne et mises à jour.
 * Il ne met en cache que des fichiers publics de l'application (code, polices, icônes, barèmes).
 * Les données client (localStorage, IndexedDB) ne transitent jamais par lui et ne sont jamais envoyées sur le réseau.
 *
 * BUILD est remplacé à chaque déploiement par le workflow GitHub (identifiant du commit) : le navigateur détecte
 * alors une nouvelle version, la précharge et l'outil propose « Mettre à jour ».
 */
const BUILD = "__BUILD__";
const CACHE = "ndfik-" + BUILD;
const DEV = BUILD.startsWith("__");   // non remplacé (déploiement sans le workflow, test local) : réseau d'abord pour tous les fichiers
const CORE = [
  "./", "index.html", "manifest.webmanifest",
  "css/app.css", "css/fonts.css",
  "js/app.js", "js/config.js", "js/baremes.js", "js/version.js",
  "data/baremes.json",
  "fonts/archivo-latin-500-normal.woff2", "fonts/archivo-latin-700-normal.woff2", "fonts/archivo-latin-800-normal.woff2",
  "fonts/source-sans-3-latin-400-normal.woff2", "fonts/source-sans-3-latin-600-normal.woff2", "fonts/source-sans-3-latin-700-normal.woff2",
  "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png", "icons/favicon-32.png",
  "vendor/jspdf.umd.min.js", "vendor/jspdf.plugin.autotable.min.js",
  "vendor/pdfjs/pdf.min.mjs", "vendor/pdfjs/pdf.worker.min.mjs",
  "vendor/pdfjs/wasm/openjpeg.wasm", "vendor/pdfjs/wasm/openjpeg_nowasm_fallback.js",
  "vendor/pdfjs/wasm/jbig2.wasm", "vendor/pdfjs/wasm/jbig2_nowasm_fallback.js", "vendor/pdfjs/wasm/qcms_bg.wasm"
];
// Toujours depuis le réseau quand il est disponible (avec repli sur le cache) : la page et les barèmes,
// pour qu'une revalorisation poussée sur GitHub soit prise en compte dès l'ouverture suivante.
const NETWORK_FIRST = [/\/$/, /\/index\.html$/, /\/data\/baremes\.json$/];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE.map(u => new Request(u, {cache: "reload"})))));
});
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("ndfik-") && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener("message", e => { if (e.data === "skipWaiting") self.skipWaiting(); });

async function networkFirst(req) {
  const c = await caches.open(CACHE);
  try {
    const r = await Promise.race([fetch(req, {cache: "no-cache"}), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 4000))]);
    if (r && r.ok) c.put(req, r.clone());
    return r;
  } catch (e) {
    return (await c.match(req, {ignoreSearch: true})) || (req.mode === "navigate" ? c.match("index.html") : Response.error());
  }
}
async function cacheFirst(req) {
  const c = await caches.open(CACHE), hit = await c.match(req, {ignoreSearch: true});
  if (hit) return hit;
  const r = await fetch(req);
  if (r && r.ok && r.type === "basic") c.put(req, r.clone());   // ex. polices PDF standard, cmaps : mis en cache au premier usage
  return r;
}
self.addEventListener("fetch", e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope);
  if (!url.pathname.startsWith(scope.pathname)) return;
  e.respondWith(DEV || req.mode === "navigate" || NETWORK_FIRST.some(r => r.test(url.pathname)) ? networkFirst(req) : cacheFirst(req));
});
