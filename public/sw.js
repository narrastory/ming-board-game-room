/* global self, caches */
const build = /* BUILD_CONFIG */ null;
const scope = self.registration.scope;
const prefix = 'reversi:' + scope + ':';
const engineCache = prefix + 'engine-' + build?.engine.version;
const appCache = prefix + 'app-' + build?.appVersion;
const pendingWrites = new Map();

self.addEventListener('install', event => {
  if (!build) return;
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(appCache);
      await cache.addAll(build.appFiles.map(path => new Request(new URL(path, scope), { cache: 'reload' })));
    } catch {
      // Isolation can still work when caching is unavailable.
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try {
      const names = await caches.keys();
      await Promise.all(names.filter(name => name.startsWith(prefix) && name !== engineCache && name !== appCache)
        .map(name => caches.delete(name)));
    } finally {
      await self.clients.claim();
    }
  })());
});

function isolated(response) {
  if (response.type === 'opaque' || response.type === 'opaqueredirect' || response.type === 'error') return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function openCache(name) {
  try { return await caches.open(name); }
  catch { return undefined; }
}

async function engineResponse(event) {
  const request = event.request;
  const cache = await openCache(engineCache);
  await pendingWrites.get(request.url);
  const existing = await cache?.match(request);
  if (existing) return existing;

  const response = await fetch(request, { cache: 'reload' });
  if (cache && response.ok) {
    const writing = cache.put(request, response.clone()).catch(() => undefined);
    pendingWrites.set(request.url, writing);
    event.waitUntil(writing.finally(() => pendingWrites.delete(request.url)));
  }
  return response;
}

async function appResponse(event, path) {
  const request = event.request;
  const cache = await openCache(appCache);
  try {
    const response = await fetch(request);
    if (cache && response.ok && path !== 'engine-manifest.json') {
      event.waitUntil(cache.put(request, response.clone()).catch(() => undefined));
    }
    return response;
  } catch (error) {
    if (path === 'engine-manifest.json') return Response.json(build.engine);
    const existing = await cache?.match(request)
      ?? (request.mode === 'navigate' ? await cache?.match(new URL('index.html', scope)) : undefined);
    if (existing) return existing;
    throw error;
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (!build || request.method !== 'GET' || !request.url.startsWith(scope)
    || request.headers.has('range') || request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;
  const path = new URL(request.url).pathname.slice(new URL(scope).pathname.length);
  const response = path.startsWith('ort/') || path.startsWith('models/')
    ? engineResponse(event)
    : appResponse(event, path);
  event.respondWith(response.then(isolated));
});
