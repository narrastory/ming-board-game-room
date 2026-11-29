/* global self, caches */
const build = /* BUILD_CONFIG */ null;
const scope = self.registration.scope;
const prefix = 'reversi:' + scope + ':';
const assetCache = prefix + 'engine-assets';
const appCache = prefix + 'app-' + build?.appVersion;
const pendingDownloads = new Map();
// These same-origin files are static. Preload and module requests can carry different Origin headers.
const staticMatch = { ignoreVary: true };

function assetKey(path, hash) {
  const key = new URL(path, scope);
  key.searchParams.set('v', hash);
  return key.href;
}

async function refreshAssetCache(names) {
  const cache = await caches.open(assetCache);
  const current = Object.entries(build.engine.files);
  const legacyName = prefix + 'engine-' + build.engine.version;
  if (names.includes(legacyName)) {
    const legacy = await caches.open(legacyName);
    for (const [path, { hash }] of current) {
      const key = assetKey(path, hash);
      if (!await cache.match(key, staticMatch)) {
        const response = await legacy.match(new URL(path, scope), staticMatch);
        if (response) await cache.put(key, response);
      }
    }
  }
  const keys = new Set(current.map(([path, { hash }]) => assetKey(path, hash)));
  await Promise.all((await cache.keys()).filter(request => !keys.has(request.url))
    .map(request => cache.delete(request, staticMatch)));
}

self.addEventListener('install', event => {
  if (!build) return;
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(appCache);
      await cache.addAll(build.appFiles.map(path => new Request(new URL(path, scope), { cache: 'reload' })));
    } catch (error) {
      // Keep the active offline bundle if an update is only partially deployed.
      if (self.registration.active) throw error;
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try {
      const names = await caches.keys();
      if (build) await refreshAssetCache(names);
      await Promise.all(names.filter(name => name.startsWith(prefix) && name !== assetCache && name !== appCache)
        .map(name => caches.delete(name)));
    } catch {
      // The worker still supplies isolation in profiles where Cache Storage is restricted.
    }
    await self.clients.claim();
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

async function engineResponse(event, key) {
  const request = event.request;
  const cache = await openCache(assetCache);
  if (!cache) return fetch(request, { cache: 'reload' });

  const pending = pendingDownloads.get(key);
  if (pending) {
    await pending;
    return await cache.match(key, staticMatch) ?? fetch(request, { cache: 'reload' });
  }

  const load = (async () => {
    const existing = await cache.match(key, staticMatch);
    if (existing) return { response: existing };
    const response = await fetch(request, { cache: 'reload' });
    const write = response.ok ? cache.put(key, response.clone()) : undefined;
    return { response, write };
  })();
  const saving = load.then(({ write }) => write).catch(() => undefined)
    .finally(() => pendingDownloads.delete(key));
  pendingDownloads.set(key, saving);
  event.waitUntil(saving);
  return (await load).response;
}

async function appResponse(event, path) {
  const request = event.request;
  if (path === 'engine-manifest.json') return Response.json(build.engine);
  const cache = await openCache(appCache);
  try {
    const response = await fetch(request);
    if (cache && response.ok) {
      event.waitUntil(cache.put(request, response.clone()).catch(() => undefined));
    }
    return response;
  } catch (error) {
    const existing = await cache?.match(request, staticMatch)
      ?? (request.mode === 'navigate' ? await cache?.match(new URL('index.html', scope), staticMatch) : undefined);
    if (existing) return existing;
    throw error;
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (!build || request.method !== 'GET' || !request.url.startsWith(scope)
    || request.headers.has('range') || request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;
  const path = new URL(request.url).pathname.slice(new URL(scope).pathname.length);
  const asset = build.engine.files[path];
  const response = asset?.hash
    ? engineResponse(event, assetKey(path, asset.hash))
    : appResponse(event, path);
  event.respondWith(response.then(isolated));
});
