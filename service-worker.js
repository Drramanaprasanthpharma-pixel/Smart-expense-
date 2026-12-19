const CACHE_NAME = "payment-scanner-v3";
const APP_SHELL = [
  "./",
  "./index.html",
  "./app.js",
  "./ocr-refine.js",
  "./config.js",
  "./local-store.js",
  "./cloud-store.js",
  "./vendor/supabase.js",
  "./manifest.webmanifest",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./tess/tesseract.min.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith("payment-scanner-") && name !== CACHE_NAME)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

// App code (our own .js / .webmanifest files) is fetched from the network first so
// updates and edits to config.js reach every phone, falling back to the cached copy
// when offline or when the connection is too slow to wait for.
async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const network = fetch(request).then(async (response) => {
    if (response.ok && response.type === "basic") {
      await cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  });
  if (!cached) return network;
  return Promise.race([
    network.catch(() => cached),
    new Promise((resolve) => setTimeout(() => resolve(cached), 3500)),
  ]);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const requestUrl = new URL(request.url);
  if (request.method !== "GET" || requestUrl.origin !== self.location.origin) return;
  // Live data is never cached here, even if the backend is served from the same origin.
  if (/\/(?:rest|auth|storage|realtime)\/v1\//.test(requestUrl.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put("./index.html", response.clone()).catch((error) => {
            console.warn("Could not update the offline app shell.", error);
          });
        }
        return response;
      } catch (error) {
        const cached = await caches.match("./index.html");
        if (cached) return cached;
        throw error;
      }
    })());
    return;
  }

  const isAppCode = /\.(?:js|webmanifest)$/.test(requestUrl.pathname)
    && !/\/(?:tess|lang|vendor)\//.test(requestUrl.pathname);
  if (isAppCode) {
    event.respondWith(networkFirst(request));
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;

    const response = await fetch(request);
    if (response.ok && response.type === "basic") {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone()).catch((error) => {
        console.warn("Could not cache this app resource for offline use.", error);
      });
    }
    return response;
  })());
});
