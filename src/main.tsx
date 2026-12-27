import React from 'react';
import ReactDOM from 'react-dom/client';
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

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
