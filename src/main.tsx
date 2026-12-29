/// <reference types="vite-plugin-pwa/vanillajs" />
import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import './index.css';

try {
  const tg = (
    window as unknown as {
      Telegram?: { WebApp?: { ready?: () => void; expand?: () => void } };
    }
  ).Telegram?.WebApp;
  tg?.ready?.();
  tg?.expand?.();
} catch {
  // Standalone browser / iOS PWA
}

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const VISIBILITY_THROTTLE_MS = 60_000;
  const PERIODIC_UPDATE_MS = 30 * 60_000;
  let lastUpdateCheck = 0;
  let reloading = false;
  const hadController = Boolean(navigator.serviceWorker.controller);

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    try {
      if (localStorage.getItem('day_hq_dirty_v1') === '1') return;
    } catch {
      // Ignore storage access errors in restricted contexts
    }
    reloading = true;
    window.location.reload();
  });

  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      const checkUpdate = (force = false) => {
        if (navigator.onLine === false) return;
        const now = Date.now();
        if (!force && now - lastUpdateCheck < VISIBILITY_THROTTLE_MS) return;
        lastUpdateCheck = now;
        void registration.update().catch(() => {});
      };

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          checkUpdate(false);
        }
      });

      window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          checkUpdate(true);
        }
      }, PERIODIC_UPDATE_MS);
    },
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
