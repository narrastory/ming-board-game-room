let registration: Promise<void> | undefined;
const refreshed = 'reversi-coi-reloaded';

export function ensureServiceWorker(): Promise<void> {
  return registration ??= register();
}

async function register() {
  if (import.meta.env.DEV || !('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register(new URL('sw.js', document.baseURI), { scope: './' });
    await navigator.serviceWorker.ready;
    if (window.crossOriginIsolated) return;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>(resolve => {
        const onChange = () => {
          window.clearTimeout(timeout);
          navigator.serviceWorker.removeEventListener('controllerchange', onChange);
          resolve();
        };
        const timeout = window.setTimeout(onChange, 1500);
        navigator.serviceWorker.addEventListener('controllerchange', onChange, { once: true });
      });
    }
    if (!navigator.serviceWorker.controller || sessionStorage.getItem(refreshed)) return;
    sessionStorage.setItem(refreshed, '1');
    location.reload();
    // Leave initialization to the refreshed, isolated document.
    await new Promise<void>(() => {});
  } catch {
    // Restricted browser profiles can still run on single-threaded WASM.
  }
}
