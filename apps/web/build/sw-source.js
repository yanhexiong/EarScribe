/* CACHE_NAME and SHELL_FILES are injected by the Vite build. */
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('listening-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    /^\/api(?:\/|$)/.test(url.pathname)
  )
    return;
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => (await caches.open(CACHE_NAME)).match('/index.html')),
    );
  } else if (SHELL_FILES.includes(url.pathname) && !url.search && !request.headers.has('Range')) {
    event.respondWith(
      (async () =>
        (await caches.open(CACHE_NAME)).match(request).then((hit) => hit ?? fetch(request)))(),
    );
  }
});
