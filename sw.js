/**
 * sw.js — Service Worker
 * Offline-first: all app assets cached on install.
 * Network-first for journey.json (data may update); cache-first for everything else.
 */

const CACHE_NAME = "breath-environment-v1";

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./state-machine.js",
  "./journey-loader.js",
  "./breath-line.js",
  "./visual-controller.js",
  "./audio-controller.js",
  "./data/journey.json",
];

// ─── Install: cache all assets ────────────────────────────────────────────────

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

// ─── Activate: delete old caches ──────────────────────────────────────────────

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(k => k !== CACHE_NAME)
          .map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// ─── Fetch: cache-first (network-first for journey.json) ─────────────────────

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);

  // Only handle same-origin requests
  if (url.origin !== self.location.origin) return;

  // Network-first for data file (keeps journey updates live)
  if (url.pathname.endsWith("journey.json")) {
    event.respondWith(networkFirst(event.request));
    return;
  }

  // Cache-first for all other assets
  event.respondWith(cacheFirst(event.request));
});

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    return new Response("Offline — asset not cached", { status: 503 });
  }
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    return cached || new Response("Offline", { status: 503 });
  }
}
