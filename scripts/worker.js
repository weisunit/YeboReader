/* global VERSION, FILES */
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION);
      await cache.addAll(FILES.map((path) => new Request(path, { cache: "reload", credentials: "omit" })));
    })(),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("readers-shell-") && name !== VERSION) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cached = await caches.open(VERSION);
        if (url.pathname === "/offline") return (await cached.match("/offline")) || fetch(req);
        try {
          return await fetch(req);
        } catch {
          const id = url.pathname.match(/^\/read\/([a-f0-9-]{36})$/i)?.[1];
          return Response.redirect(url.origin + "/offline" + (id ? "?book=" + id : ""), 302);
        }
      })(),
    );
  } else if (FILES.includes(url.pathname) && url.pathname !== "/offline") {
    event.respondWith(
      caches.open(VERSION).then(async (cache) => (await cache.match(url.pathname)) || fetch(req)),
    );
  }
});
