/*
 * Keeps what the app downloads on the device, so a second visit starts from disk and works without a network:
 *   - the app's own hashed files (/assets/…), the Python runtime, its packages and other versioned CDN files are kept
 *     for good, because their URLs change when their bytes do;
 *   - PyPI's release lists are kept for a day;
 *   - the rest of the app's own files (icons, fonts, the LaTeX engine) are served from disk and refreshed behind the scenes;
 *   - pages come from the network, and from disk only when the network is down.
 * User files and media live in Cache Storage and IndexedDB, written by the app itself; this never touches them.
 * The rules for CDN and PyPI downloads match src/lib/runtime-asset-cache.ts, which does the same inside workers; they share a cache.
 */
const RUNTIME = 'sensei-runtime-assets-v1'
const SHELL = 'sensei-shell-v1'
const CACHED_AT = 'x-sensei-cached-at'
const INDEX_TTL_MS = 24 * 60 * 60 * 1000
const VERSIONED_NPM = /^\/npm\/(?:@[^/]+\/)?[^/@]+@\d+\.\d+\.\d+[^/]*\//

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Drop the caches of older versions of this file. Only names it could have made: user files are kept elsewhere.
      for (const name of await caches.keys()) {
        if (/^sensei-(runtime-assets|shell)-v\d+$/.test(name) && name !== RUNTIME && name !== SHELL) await caches.delete(name)
      }
      await self.clients.claim()
    })(),
  )
})

function lifetimeOf(url) {
  if (url.origin === 'https://cdn.jsdelivr.net')
    return url.pathname.startsWith('/pyodide/v') || VERSIONED_NPM.test(url.pathname) ? 'forever' : null
  if (url.origin === 'https://files.pythonhosted.org') return 'forever'
  if (url.origin === 'https://pypi.org') return 'daily'
  if (url.origin === self.location.origin) return url.pathname.startsWith('/assets/') ? 'forever' : 'shell'
  return null
}

const cacheable = (response) => response.ok && response.status === 200 && (response.type === 'basic' || response.type === 'cors')

/** Stores a copy of a response, stamped with the time. Never fails the request it belongs to. */
function store(event, cacheName, request, response) {
  const headers = new Headers(response.headers)
  // The body is already decoded, so these would describe bytes that are no longer there.
  for (const name of ['content-encoding', 'content-length', 'transfer-encoding']) headers.delete(name)
  headers.set(CACHED_AT, String(Date.now()))
  // Copy now: once the page starts reading the response, it can no longer be cloned.
  const copy = new Response(response.clone().body, { status: response.status, statusText: response.statusText, headers })
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.put(request, copy))
      .catch(() => undefined),
  )
}

async function cacheFirst(event, request, lifetime) {
  const cache = await caches.open(RUNTIME)
  const cached = await cache.match(request)
  if (cached) {
    const age = Date.now() - Number(cached.headers.get(CACHED_AT))
    if (lifetime === 'forever' || (Number.isFinite(age) && age < INDEX_TTL_MS)) return cached
  }
  try {
    const response = await fetch(request)
    if (cacheable(response)) store(event, RUNTIME, request, response)
    return response
  } catch (error) {
    // Offline: a stale answer is better than none.
    if (cached) return cached
    throw error
  }
}

async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(SHELL)
  const cached = await cache.match(request)
  const refresh = fetch(request)
    .then((response) => {
      if (cacheable(response)) store(event, SHELL, request, response)
      return response
    })
    .catch(() => undefined)
  if (cached) {
    event.waitUntil(refresh)
    return cached
  }
  return (await refresh) ?? Response.error()
}

async function networkFirst(event, request) {
  try {
    const response = await fetch(request)
    if (cacheable(response)) store(event, SHELL, request, response)
    return response
  } catch (error) {
    const cache = await caches.open(SHELL)
    // The app is one page that routes in the browser, so any page can stand in for another.
    const cached = (await cache.match(request)) ?? (await cache.match('/')) ?? (await cache.match('/index.html'))
    if (cached) return cached
    throw error
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  // Partial (range) answers and anything that writes are never kept.
  if (request.method !== 'GET' || request.headers.has('range')) return
  const url = new URL(request.url)
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') return
  if (url.origin === self.location.origin && url.pathname === '/sw.js') return

  if (request.mode === 'navigate' && url.origin === self.location.origin) {
    event.respondWith(networkFirst(event, request))
    return
  }
  const lifetime = lifetimeOf(url)
  if (lifetime === 'forever' || lifetime === 'daily') event.respondWith(cacheFirst(event, request, lifetime))
  else if (lifetime === 'shell') event.respondWith(staleWhileRevalidate(event, request))
})
