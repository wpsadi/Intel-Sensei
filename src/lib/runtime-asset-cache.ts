const CACHE_NAME = 'sensei-runtime-assets-v1'
const CDN_ORIGIN = 'https://cdn.jsdelivr.net'
const PYPI_INDEX_ORIGIN = 'https://pypi.org'
const PYPI_FILES_ORIGIN = 'https://files.pythonhosted.org'
const INDEX_TTL_MS = 24 * 60 * 60 * 1000
const CACHED_AT_HEADER = 'x-sensei-cached-at'
const networkFetch = globalThis.fetch.bind(globalThis)

/** `/npm/<package>@<exact version>/…`, scoped or not. A version in the path means the bytes never change. */
const VERSIONED_NPM = /^\/npm\/(?:@[^/]+\/)?[^/@]+@\d+\.\d+\.\d+[^/]*\//

/**
 * How long a download stays valid. `forever`: the URL names an exact version or a content hash, so the bytes can never
 * change. `daily`: the answer changes over time (PyPI's list of releases). null: not cached here.
 * `public/sw.js` applies the same rules in the page; keep the two in step.
 */
function lifetimeOf(url: URL): 'forever' | 'daily' | null {
  if (url.origin === CDN_ORIGIN) return url.pathname.startsWith('/pyodide/v') || VERSIONED_NPM.test(url.pathname) ? 'forever' : null
  // micropip gets package metadata from PyPI and wheels from pythonhosted.org; a wheel's file name includes its version.
  if (url.origin === PYPI_FILES_ORIGIN) return 'forever'
  if (url.origin === PYPI_INDEX_ORIGIN) return 'daily'
  // Vite emits hashed JavaScript chunks, wasm and data files under /assets/.
  if (url.origin === self.location.origin && url.pathname.startsWith('/assets/')) return 'forever'
  return null
}

/** Cache runtime downloads that name their version; leave requests and responses outside these rules untouched. */
export async function fetchRuntimeAsset(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init)
  const lifetime = lifetimeOf(new URL(request.url))
  // Range requests get partial answers, which must not be stored as the whole file.
  if (request.method !== 'GET' || !lifetime || request.headers.has('range') || typeof caches === 'undefined') return networkFetch(request)

  const cache = await caches.open(CACHE_NAME)
  const cached = await cache.match(request)
  if (cached) {
    if (lifetime === 'forever') return cached
    const cachedAt = Number(cached.headers.get(CACHED_AT_HEADER))
    if (Number.isFinite(cachedAt) && Date.now() - cachedAt < INDEX_TTL_MS) return cached
    void cache.delete(request).catch(() => undefined)
  }

  const response = await networkFetch(request)
  if (response.ok && response.status === 200 && (response.type === 'basic' || response.type === 'cors')) {
    const headers = new Headers(response.headers)
    // The body is already decoded, so these would describe bytes that are no longer there.
    for (const name of ['content-encoding', 'content-length', 'transfer-encoding']) headers.delete(name)
    headers.set(CACHED_AT_HEADER, String(Date.now()))
    // Runtime startup must not depend on Cache Storage quota or write speed.
    // In particular, wheel downloads can be large and cache writes may fail.
    void cache
      .put(request, new Response(response.clone().body, { status: response.status, statusText: response.statusText, headers }))
      .catch(() => undefined)
  }
  return response
}

/** Install in dedicated workers before their runtime begins requesting wasm/data files. */
export function installRuntimeAssetCache() {
  globalThis.fetch = fetchRuntimeAsset
}
