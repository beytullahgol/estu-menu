const SHELL_CACHE = "estu-menu-shell-v10";
const DATA_CACHE = "estu-menu-data-v10";
const SHELL_FILES = [
  "./",
  "./index.html",
  "./kurulum.html",
  "./styles.css?v=10",
  "./app.js?v=10",
  "./manifest.json",
  "./icon.svg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.all(
          SHELL_FILES.map((url) =>
            fetch(new Request(url, { cache: "reload" }))
              .then((res) => (res.ok ? cache.put(url, res) : null))
              .catch(() => null)
          )
        )
      )
      .then(() => self.skipWaiting())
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

  const isNav = req.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith(".html");
  const isData = url.pathname.endsWith(".json");
  const targetCache = isData ? DATA_CACHE : SHELL_CACHE;

  // Network-first + HTML/JSON isteklerinde no-cache doğrulaması:
  // İnternet varken her zaman en güncel tasarım ve veri gelir,
  // internet yoksa son önbellekten çevrimdışı çalışır.
  const networkReq = isNav || isData ? new Request(req, { cache: "no-cache" }) : req;

  event.respondWith(
    fetch(networkReq)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(targetCache).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((hit) => hit || (isNav ? caches.match("./index.html") : undefined))
      )
  );
});
