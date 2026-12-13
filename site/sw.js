const SHELL_CACHE = "estu-menu-shell-v7";
const DATA_CACHE = "estu-menu-data-v7";
const SHELL_FILES = [
  "./",
  "./index.html",
  "./kurulum.html",
  "./styles.css?v=7",
  "./app.js?v=7",
  "./manifest.json",
  "./icon.svg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== SHELL_CACHE && k !== DATA_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const targetCache = url.pathname.endsWith(".json") ? DATA_CACHE : SHELL_CACHE;

  // Network-first: internet varken her zaman en güncel tasarım ve veri gelsin,
  // internet yoksa son önbellekten çevrimdışı çalışsın.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(targetCache).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
