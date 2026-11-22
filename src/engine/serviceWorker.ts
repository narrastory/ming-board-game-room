let registration: Promise<void> | undefined;
const refreshed = 'reversi-coi-reloaded';

export function ensureServiceWorker(): Promise<void> {
  return registration ??= new Promise<void>(resolve => {
    // A restricted profile can leave registration or readiness pending.
    const timeout = window.setTimeout(resolve, 4000);
    void register().finally(() => {
      window.clearTimeout(timeout);
      resolve();
    });
  });
}

async function register() {
  if (import.meta.env.DEV || !('serviceWorker' in navigator)) return;
  try {
    const worker = await navigator.serviceWorker.register(new URL('sw.js', document.baseURI), {
      scope: './', updateViaCache: 'none',
    });
    if (!worker) return;
    if (navigator.serviceWorker.controller) {
      // A returning page can keep using its active worker if the update check is offline.
      await worker.update().catch(() => undefined);
      const incoming = worker.installing ?? worker.waiting;
      if (incoming) await waitForActivation(incoming);
    }
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await waitForController();
    if (window.crossOriginIsolated) return;
    if (!navigator.serviceWorker.controller || sessionStorage.getItem(refreshed)) return;
    sessionStorage.setItem(refreshed, '1');
    location.reload();
    // Leave initialization to the refreshed, isolated document.
    await new Promise<void>(() => {});
  } catch {
    // Restricted browser profiles can still run on single-threaded WASM.
  }
}

function waitForActivation(incoming: ServiceWorker) {
  return new Promise<void>(resolve => {
    const finish = () => {
      window.clearTimeout(timeout);
      incoming.removeEventListener('statechange', onState);
      resolve();
    };
    const onState = () => {
      if (incoming.state === 'activated' || incoming.state === 'redundant') finish();
    };
    const timeout = window.setTimeout(finish, 4000);
    incoming.addEventListener('statechange', onState);
    onState();
  });
}

function waitForController() {
  return new Promise<void>(resolve => {
    const onChange = () => {
      window.clearTimeout(timeout);
      navigator.serviceWorker.removeEventListener('controllerchange', onChange);
      resolve();
    };
    const timeout = window.setTimeout(onChange, 1500);
    navigator.serviceWorker.addEventListener('controllerchange', onChange, { once: true });
    if (navigator.serviceWorker.controller) onChange();
  });
}
