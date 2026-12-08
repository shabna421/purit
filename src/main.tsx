import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

const RELOADED_VERSION_KEY = 'purit_reloaded_app_version';
const VERSION_CHECK_INTERVAL_MS = 60_000;

function initAppUpdateSync() {
  if (typeof window === 'undefined') return;

  let isReloading = false;
  let swRegistration: ServiceWorkerRegistration | null = null;

  const reloadOnce = (versionKey?: string) => {
    if (isReloading) return;
    if (versionKey) {
      try {
        if (window.sessionStorage.getItem(RELOADED_VERSION_KEY) === versionKey) {
          return;
        }
        window.sessionStorage.setItem(RELOADED_VERSION_KEY, versionKey);
      } catch {
        // Ignore sessionStorage errors
      }
    }
    isReloading = true;
    window.location.reload();
  };

  const clearShellCaches = async () => {
    if (!('caches' in window)) return;
    try {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((key) => window.caches.delete(key)));
    } catch {
      // Ignore cache cleanup errors
    }
  };

  const checkForNewBuild = async () => {
    if (typeof __APP_BUILD_ID__ === 'undefined' || __APP_BUILD_ID__ === 'dev') return;

    try {
      const response = await fetch(`/version.json?t=${Date.now()}`, {
        cache: 'no-store',
        headers: {'Cache-Control': 'no-cache'},
      });
      if (!response.ok) return;

      const payload = (await response.json()) as {version?: string};
      const latestVersion = payload?.version;
      if (latestVersion && latestVersion !== __APP_BUILD_ID__) {
        await clearShellCaches();
        if (swRegistration) {
          await swRegistration.update().catch(() => undefined);
        }
        reloadOnce(latestVersion);
      }
    } catch {
      // Offline or transient network error; skip update check
    }
  };

  if ('serviceWorker' in navigator) {
    let hadController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      try {
        if (
          typeof __APP_BUILD_ID__ !== 'undefined' &&
          window.sessionStorage.getItem(RELOADED_VERSION_KEY) === __APP_BUILD_ID__
        ) {
          window.sessionStorage.removeItem(RELOADED_VERSION_KEY);
          return;
        }
      } catch {
        // Ignore sessionStorage errors
      }
      reloadOnce();
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js', {updateViaCache: 'none'})
        .then((registration) => {
          swRegistration = registration;

          if (registration.waiting && navigator.serviceWorker.controller) {
            registration.waiting.postMessage({type: 'SKIP_WAITING'});
          }

          registration.addEventListener('updatefound', () => {
            const installing = registration.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                installing.postMessage({type: 'SKIP_WAITING'});
              }
            });
          });

          void registration.update().catch(() => undefined);
        })
        .catch((error) => {
          console.error('Service worker registration failed:', error);
        });

      void checkForNewBuild();
    });
  } else {
    window.addEventListener('load', () => {
      void checkForNewBuild();
    });
  }

  const triggerUpdateCheck = () => {
    if (swRegistration) {
      void swRegistration.update().catch(() => undefined);
    }
    void checkForNewBuild();
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      triggerUpdateCheck();
    }
  });
  window.addEventListener('focus', triggerUpdateCheck);
  window.addEventListener('online', triggerUpdateCheck);
  window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      triggerUpdateCheck();
    }
  }, VERSION_CHECK_INTERVAL_MS);
}

initAppUpdateSync();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
