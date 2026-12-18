import './index.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App.tsx'
import { getDb } from './db/client'

// The lock screen waits for the database. Opening it here lets it start while the rest of the page downloads and React mounts.
void getDb().catch(() => {})

// Keep downloads (app files, the Python runtime and its packages) on the device, so later visits start from disk.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
