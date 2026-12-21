import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initWebAntiDebug } from './lib/antiDebug';
import './styles/index.css';

if (import.meta.env.PROD) {
  initWebAntiDebug();
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
