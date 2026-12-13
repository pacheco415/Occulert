const CACHE = 'occulert-v317';
// Keep integrity pins for both variants, but install only the supported one.
const RUNTIME_ASSETS = [
  {
    "url": "/vendor/mediapipe/face-mesh-0.4.1633559619-occulert.1/face_mesh.binarypb",
    "integrity": "sha256-E5VGvwWuuzPiYRtrlF86FinDFsqSTjPOwVR8hd3vn1M="
  },
  {
    "url": "/vendor/mediapipe/face-mesh-0.4.1633559619-occulert.1/face_mesh.js",
    "integrity": "sha256-XbhVWsgMoq1zZvuz6lPA0JWWCfyau3uL43p07BrEupw="
  },
  {
    "url": "/vendor/mediapipe/face-mesh-0.4.1633559619-occulert.1/face_mesh_solution_packed_assets.data",
    "integrity": "sha256-2+WQXFgsBGLNrqF+fm7OqS7aqMzMUVxeLnKR8su1+5k="
  },
  {
    "url": "/vendor/mediapipe/face-mesh-0.4.1633559619-occulert.1/face_mesh_solution_packed_assets_loader.js",
    "integrity": "sha256-5d6GhbKZGEgT987GaOSZAjk3rlIbcPYM0PxIMpMERuA="
  },
  {
    "url": "/vendor/mediapipe/face-mesh-0.4.1633559619-occulert.1/face_mesh_solution_simd_wasm_bin.data",
    "integrity": "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU="
  },
  {
    "url": "/vendor/mediapipe/face-mesh-0.4.1633559619-occulert.1/face_mesh_solution_simd_wasm_bin.js",
    "integrity": "sha256-dZNXRJl3mk8xwM8oKjB3RwDP4euZBtJhb1nNUeQmtF8="
  },
  {
    "url": "/vendor/mediapipe/face-mesh-0.4.1633559619-occulert.1/face_mesh_solution_simd_wasm_bin.wasm",
    "integrity": "sha256-+56c/ouDqRTkDqsu/TsNkqYfgqfJaFifIjqyp+Mx0xQ="
  },
  {
    "url": "/vendor/mediapipe/face-mesh-0.4.1633559619-occulert.1/face_mesh_solution_wasm_bin.js",
    "integrity": "sha256-zjGcQRxldU6Pmr+RH/JxYiv+WF4CfQM9OyYT7Tx+yiI="
  },
  {
    "url": "/vendor/mediapipe/face-mesh-0.4.1633559619-occulert.1/face_mesh_solution_wasm_bin.wasm",
    "integrity": "sha256-VFIvolxQW/CUJC+Wm05JGRJesNrcy1aPKvFxu9ZYZfk="
  }
];
const ALERT_AUDIO_ASSETS = [{ url: '/audio/alert.v1.wav', integrity: 'sha256-3fLbb34F09Mw3TsC1oy1Hkyg6pFnE5K5IbqP3YtPPCI=' }];
const STARTUP_GUARD_ASSETS = [{"url":"/driver-startup-guard.v77.js","integrity":"sha256-AMRCUT/ejQXfF3GrXPpDMRql9rnRv2hbAdHzNkBReZ0="}];
const EXPERIMENT_HELPER_ASSETS = [{"url":"/detection-experiments.v25.js","integrity":"sha256-ebQdgtjnNYbflnc+K4yuZ8VPWZMByZjze4y37uag3/o="}];
const TASKS_RUNTIME_ASSETS = [{"url": "/vendor/mediapipe/tasks-vision-1.0.1-occulert.1/vision_bundle.js", "integrity": "sha256-pCfCa2tALe6263Th9sdo0m7AzBWWlYyenj1RibfL9ao="}, {"url": "/vendor/mediapipe/tasks-vision-1.0.1-occulert.1/wasm/vision_wasm_internal.js", "integrity": "sha256-4XDuZ91OFsGm/NiECiBmh+WlmyLCDkqQK8RFsJVFTXM="}, {"url": "/vendor/mediapipe/tasks-vision-1.0.1-occulert.1/wasm/vision_wasm_internal.wasm", "integrity": "sha256-jaJ3pzOSbqzQR0uHBLNnQtbsMjHFeoYMW4id/48d+IY="}, {"url": "/vendor/mediapipe/tasks-vision-1.0.1-occulert.1/wasm/vision_wasm_nosimd_internal.js", "integrity": "sha256-6B1xWj1CzDNzYC6y96/3ldFkk022gOMklrZdq1N/llg="}, {"url": "/vendor/mediapipe/tasks-vision-1.0.1-occulert.1/wasm/vision_wasm_nosimd_internal.wasm", "integrity": "sha256-ooSDzULnToVb9evba0DZtmpbSeNelQILyXZp5oIqMZI="}, {"url": "/vendor/mediapipe/tasks-vision-1.0.1-occulert.1/face_landmarker.task", "integrity": "sha256-ZBhOIpsmMQe8K4BMZiXbE0H/K7cxh0sLzC/mVE4Lyf8="}];
const DRIVER_I18N_ASSETS = [{url:'/driver-i18n.v10.js',integrity:"sha256-Xkgz1UWTlcNkLXkfA2RKtWkYbiYfKBo8ilbcbCbBKcY="}];
const OPTIONAL_ASSETS = [...EXPERIMENT_HELPER_ASSETS, ...TASKS_RUNTIME_ASSETS, ...DRIVER_I18N_ASSETS];
const OPTIONAL_PATHS = new Set(OPTIONAL_ASSETS.map(asset=>asset.url));
const RUNTIME_INTEGRITY = new Map([...RUNTIME_ASSETS, ...ALERT_AUDIO_ASSETS, ...STARTUP_GUARD_ASSETS, ...OPTIONAL_ASSETS].map(asset => [asset.url, asset.integrity]));
function selectedRuntimeAssets() {
  let simd = false;
  try { simd = WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,4,1,96,0,0,3,2,1,0,10,9,1,7,0,65,0,253,15,26,11])); } catch (_) {}
  return RUNTIME_ASSETS.filter(asset => {
    if (asset.url.includes('solution_simd_wasm_bin.')) return simd;
    if (asset.url.includes('solution_wasm_bin.')) return !simd;
    return true;
  });
}
const SELECTED_RUNTIME_ASSETS = selectedRuntimeAssets();
const THEME_STARTUP = { url: '/theme-startup.v2.js', integrity: "sha256-vVuxLcf2FUlZxvPKZAh2q2rpk58hgbEosVk8w3yb6/I=" };
RUNTIME_INTEGRITY.set(THEME_STARTUP.url, THEME_STARTUP.integrity);
const THEME_STARTUP_STYLE = { url: '/theme-startup.v2.css', integrity: "sha256-4moIx5ghFUXXIgGXYjpoHppZHOohgSD9rrXh2xSJKXA=" };
RUNTIME_INTEGRITY.set(THEME_STARTUP_STYLE.url, THEME_STARTUP_STYLE.integrity);
const STATIC_ASSETS = [
  '/theme-startup.v2.css',
  '/theme-startup.v2.js',
  '/driver-overview.v3.js',
  '/driver-overview.v1.css',
  ...STARTUP_GUARD_ASSETS.map(asset => asset.url),
  '/local-history.v2.js',
  '/homepage-bootstrap.v2.js',
  '/page-actions.v2.js',

  ...SELECTED_RUNTIME_ASSETS.map(asset => asset.url),
  ...ALERT_AUDIO_ASSETS.map(asset => asset.url),
  // The root navigation already falls back to this canonical homepage.
  '/index.html',
  '/base.v47.css',
  '/inter-fonts.v2.css',
  '/app.html',
  '/manifest.json',
  '/favicon.ico',
  '/homepage.v54.css',
  '/liquid-glass.v49.css',
  '/accessibility.v52.css',
  '/portal.v49.css',
  '/homepage.v67.js',
  '/public-guidance.v67.css',
  '/driver-app.v71.css',
  '/driver-app.v156.js',
  '/lang.v49.js',
  '/security-utils.v47.js',
  '/static-page.v60.js'
];

const NETWORK_ONLY_DOCUMENTS = new Set([
  '/fleet-history.html',
]);
const NETWORK_ONLY_ASSETS = new Set([
  '/occulert-backend.v82.js',
  '/occulert-backend.v80.js',
  '/occulert-backend.v79.js',
  '/occulert-backend.v68.js',
  '/occulert-backend.v75.js',
  '/occulert-backend.v76.js',
  '/occulert-backend.v77.js',
  '/occulert-backend.v69.js',
  '/fleet-history-page.v64.js',
  '/fleet-history-page.v65.js',
  '/fleet-history-page.v66.js',
  '/fleet-history-page.v67.js',
  '/fleet-history-page.v68.js',
  '/fleet-history-page.v69.js',
  '/fleet-history-page.v70.js',
  '/fleet-history-page.v71.js',
  '/auth-helper.v47.js',
  '/passkey-auth.v47.js',
  '/auth-helper.v49.js',
  '/auth-helper.v60.js',
  '/occulert-backend.v47.js',
  '/occulert-backend.v58.js',
  '/occulert-backend.v60.js',
  '/occulert-backend.v78.js',
  '/occulert-backend.v81.js',
  '/occulert-backend.v83.js',
  '/occulert-backend.v84.js',
  '/occulert-backend.v86.js',
  '/occulert-backend.v87.js',
  '/occulert-backend.v88.js',
  '/occulert-backend.v89.js',
  '/occulert-backend.v94.js',
  '/passkey-auth.v49.js',
  '/passkey-auth.v60.js',
  '/supabase-loader.v49.js',
  '/supabase-loader.v48.js',
  '/vendor/supabase-2.112.3.js',
  '/passwordless-auth.v49.js',
  '/passwordless-auth.v60.js',
  '/passwordless-auth.v61.js',
  '/passwordless-auth.v62.js',
  '/occulert-backend.v90.js',
  '/occulert-backend.v92.js',
  '/occulert-backend.v93.js',
]);
const NETWORK_FIRST_ASSETS = new Set([
  '/driver-startup-guard.v77.js',
  '/driver-app.v60.js',
  '/driver-app.v156.js',
]);
const CRITICAL_OFFLINE_ASSETS = [
  ...STARTUP_GUARD_ASSETS.map(asset => asset.url),
  '/local-history.v2.js',
  '/page-actions.v2.js',

  ...SELECTED_RUNTIME_ASSETS.map(asset => asset.url),
  ...ALERT_AUDIO_ASSETS.map(asset => asset.url),
  '/base.v47.css',
  '/app.html',
  '/driver-app.v71.css',
  '/driver-app.v156.js',
];
const QUERY_INDEPENDENT_ASSETS = new Set([...STATIC_ASSETS, ...RUNTIME_INTEGRITY.keys()]);
const NETWORK_FIRST_TIMEOUT_MS = 2500;
const CACHE_WRITE_TIMEOUT_MS = 1000;

function offlineCacheKey(request) {
  const url = new URL(request.url);
  if (!url.search) return request;
  // Only installed static shells and pinned runtimes have query-independent
  // bytes. Never reuse arbitrary query-bearing responses or login-link URLs.
  return QUERY_INDEPENDENT_ASSETS.has(url.pathname) ? new URL(url.pathname, url.origin).href : null;
}

function matchOfflineResponse(request) {
  const key = offlineCacheKey(request);
  return key ? caches.match(key) : Promise.resolve(undefined);
}

function singleByteRange(value) {
  const match = /^bytes=[\t ]*(\d*)-(\d*)[\t ]*$/i.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  // Range positions can exceed Number's integer precision. Convert to Number
  // only after bounding the selected offsets by the actual cached byte length.
  const first = match[1] ? BigInt(match[1]) : null;
  const last = match[2] ? BigInt(match[2]) : null;
  if (first !== null && last !== null && last < first) return null;
  return { first, last };
}

async function cachedAlertAudioRange(request, asset, range) {
  try {
    const cached = await matchOfflineResponse(request);
    if (cached?.status === 200 && !cached.headers.has('content-range')) {
      const bytes = await cached.arrayBuffer();
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      let binary = '';
      for (const byte of new Uint8Array(hash)) binary += String.fromCharCode(byte);
      if ('sha256-' + btoa(binary) === asset.integrity) {
        const length = BigInt(bytes.byteLength);
        const start = range.first === null ? (range.last >= length ? 0n : length - range.last) : range.first;
        const end = range.first !== null && range.last !== null && range.last < length ? range.last : length - 1n;
        const headers = new Headers({ 'Accept-Ranges': 'bytes' });
        if (start >= length) {
          headers.set('Content-Range', `bytes */${length}`);
          headers.set('Content-Length', '0');
          return new Response(null, { status: 416, headers });
        }
        headers.set('Content-Range', `bytes ${start}-${end}/${length}`);
        headers.set('Content-Length', String(end - start + 1n));
        const contentType = cached.headers.get('content-type');
        if (contentType) headers.set('Content-Type', contentType);
        return new Response(bytes.slice(Number(start), Number(end + 1n)), { status: 206, headers });
      }
    }
  } catch (_) {}
  // A missing, partial or unverifiable cache entry keeps the original network
  // semantics. In particular, never persist a ranged network response.
  return fetch(request);
}

function settleWithin(promise, timeoutMs, fallback = null) {
  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(fallback), timeoutMs);
    Promise.resolve(promise).then(finish, () => finish(fallback));
  });
}

function fetchWithDeadline(request, timeoutMs = NETWORK_FIRST_TIMEOUT_MS, fetchOptions, readResponse) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const options = Object.assign({}, fetchOptions, controller ? { signal: controller.signal } : {});
  return new Promise(resolve => {
    let settled = false;
    const finish = response => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(response);
    };
    const timer = setTimeout(() => {
      if (controller) controller.abort();
      finish(null);
    }, timeoutMs);
    Promise.resolve().then(() => fetch(request, options)).then(response => {
      if (settled) return null;
      return readResponse ? readResponse(response, () => !settled) : response;
    }).then(finish, () => finish(null));
  });
}

function bufferNetworkOnlyScript(response, isPending) {
  return response.arrayBuffer().then(bytes => {
    if (!isPending()) return null;
    const headers = new Headers(response.headers);
    // Fetch decodes the body. Forwarding the original wire length or encoding
    // would describe different bytes in the reconstructed script response.
    headers.delete('content-encoding');
    headers.delete('content-length');
    const body = [204, 205, 304].includes(response.status) ? null : bytes;
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
  });
}

function completeNetworkResponse(response, isPending) {
  // Verify the complete transfer before delivering or caching it. Returning
  // the native response preserves its final URL, redirects, and decoding.
  return response.clone().arrayBuffer().then(() => isPending() ? response : null);
}

function cacheResponseBestEffort(request, response, timeoutMs = CACHE_WRITE_TIMEOUT_MS) {
  // Do not persist query values (which may contain sign-in credentials) or
  // replace an installed canonical response with query-dependent network data.
  if (new URL(request.url).search) return Promise.resolve();
  let copy;
  try {
    copy = response.clone();
  } catch (error) {
    return Promise.resolve();
  }
  const update = Promise.resolve().then(() => caches.open(CACHE)).then(cache => cache.put(request, copy));
  return settleWithin(update, timeoutMs);
}

// Bound the complete transfer and cache write, including the response body. A stalled
// noncritical file must not hold an otherwise usable offline installation open.
function cacheInstallAsset(cache, url) {
  const controller = new AbortController();
  const integrity = RUNTIME_INTEGRITY.get(url);
  const request = new Request(new URL(url, self.location.origin), { signal: controller.signal, ...(integrity ? { integrity } : {}) });
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => {
      // Settle even if an underlying cache operation ignores cancellation.
      finish(new Error('Offline asset installation timed out'));
      controller.abort();
    }, 30_000);
    Promise.resolve().then(async () => {
      const response = await fetch(request);
      if (settled) return;
      // Match cache.add's success requirements; cache.put also validates Vary.
      if (!response.ok || response.status === 206) throw new Error('Offline asset download failed');
      await response.clone().arrayBuffer();
      if (settled) return;
      // Keep this Cache object: a late write cannot reopen a discarded install.
      await cache.put(request, response);
    }).then(() => finish(), error => finish(error || new Error('Offline asset installation failed')));
  });
}

self.addEventListener('install', event => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(CACHE);
        await Promise.allSettled(STATIC_ASSETS.map(url => cacheInstallAsset(cache, url)));
        const criticalResponses = await Promise.all(CRITICAL_OFFLINE_ASSETS.map(url => cache.match(url)));
        if (criticalResponses.some(response => !response)) throw new Error('Critical offline assets were not cached');
        await self.skipWaiting();
      } catch (error) {
        await caches.delete(CACHE);
        throw error;
      }
    })()
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clientList => {
      for (const client of clientList) {
        if (client.url.includes('/app.html') && 'focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow('/app.html');
    })
  );
});

// Optional runtimes verify cached bytes too: a cached corrupt model is unusable.
async function verifiedOptionalResponse(request, path) {
 const pin=RUNTIME_INTEGRITY.get(path),key=offlineCacheKey(request),cached=await matchOfflineResponse(request);
 if(cached){try{const bytes=await cached.clone().arrayBuffer(),hash=await crypto.subtle.digest('SHA-256',bytes);let binary='';for(const b of new Uint8Array(hash))binary+=String.fromCharCode(b);if('sha256-'+btoa(binary)===pin)return cached}catch(_){}const cache=await caches.open(CACHE);await cache.delete(key)}
 const response=await fetchWithDeadline(new Request(request,{integrity:pin}),15000,undefined,completeNetworkResponse);
 if(response?.ok)await cacheResponseBestEffort(request,response);
 return response||Response.error();
}
self.addEventListener('message',event=>{
 if(event.data?.type==='occulert.tasks.runtime'&&event.ports?.[0])event.ports[0].postMessage({type:'occulert.tasks.runtime',pins:TASKS_RUNTIME_ASSETS});
});
self.addEventListener('fetch', event => {
  const req = event.request;

  if (req.method !== 'GET' || req.headers?.has('authorization')) return;
  const url = new URL(req.url);
  // Let the browser handle foreign requests without consulting the app cache.
  if (url.origin !== self.location.origin) return;
  if (req.headers?.has('range')) {
    // If-Range validators and every other ranged resource remain on the network.
    if (url.pathname === '/audio/alert.v1.wav' && !url.search && !url.hash && !req.headers.has('if-range')) {
      const asset = ALERT_AUDIO_ASSETS.find(asset => asset.url === url.pathname);
      const range = singleByteRange(req.headers.get('range'));
      if (asset && range) event.respondWith(cachedAlertAudioRange(req, asset, range));
    }
    return;
  }
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) return;
  if(url.origin===self.location.origin&&OPTIONAL_PATHS.has(url.pathname)){event.respondWith(verifiedOptionalResponse(req,url.pathname));return}
  if (url.origin === self.location.origin && NETWORK_ONLY_DOCUMENTS.has(url.pathname)) {
    event.respondWith(fetchWithDeadline(req, NETWORK_FIRST_TIMEOUT_MS, { cache: 'no-store' }, completeNetworkResponse)
      .then(response => response || new Response(
        '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fleet history unavailable</title><main><h1>Fleet history needs a connection</h1><p>Reconnect and reload this page to verify your account and load protected records.</p><a href="/fleet-history.html">Try again</a></main></html>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
      )));
    return;
  }
  if (url.origin === self.location.origin && NETWORK_ONLY_ASSETS.has(url.pathname)) {
    event.respondWith(fetchWithDeadline(req, NETWORK_FIRST_TIMEOUT_MS, { cache: 'no-store' }, bufferNetworkOnlyScript)
      .then(response => response || Response.error()));
    return;
  }
  if (url.origin === self.location.origin && NETWORK_FIRST_ASSETS.has(url.pathname)) {
    const integrity = RUNTIME_INTEGRITY.get(url.pathname);
    const verifiedRequest = integrity ? new Request(req, { integrity }) : req;
    const networkAttempt = fetchWithDeadline(verifiedRequest, NETWORK_FIRST_TIMEOUT_MS, undefined, completeNetworkResponse);
    const cacheUpdate = networkAttempt
      .then(response => response && response.ok ? cacheResponseBestEffort(req, response) : null)
      .catch(() => null);
    if (typeof event.waitUntil === 'function') event.waitUntil(cacheUpdate);
    event.respondWith((async () => {
      const networkResponse = await networkAttempt;
      if (networkResponse && networkResponse.ok) return networkResponse;
      const cachedResponse = await matchOfflineResponse(req);
      if (cachedResponse) return cachedResponse;
      return networkResponse || Response.error();
    })());
    return;
  }

  if (url.origin === self.location.origin && (req.mode === 'navigate' || url.pathname.endsWith('.html'))) {
    const networkAttempt = fetchWithDeadline(req, NETWORK_FIRST_TIMEOUT_MS, undefined, completeNetworkResponse);
    const cacheUpdate = networkAttempt
      .then(response => response && response.ok ? cacheResponseBestEffort(req, response) : null)
      .catch(() => null);
    if (typeof event.waitUntil === 'function') event.waitUntil(cacheUpdate);
    event.respondWith((async () => {
      const networkResponse = await networkAttempt;
      // Preserve client errors such as a missing page without discarding a
      // cached document on a failed request or a bodyless 304 response.
      if (networkResponse && (networkResponse.ok ||
          (networkResponse.status >= 400 && networkResponse.status < 500))) return networkResponse;
      const cachedResponse = await matchOfflineResponse(req) || await caches.match('/index.html');
      return cachedResponse || networkResponse || Response.error();
    })());
    return;
  }

  event.respondWith(
    matchOfflineResponse(req).then(match => {
      if (match) return match;
      const integrity = url.origin === self.location.origin && RUNTIME_INTEGRITY.get(url.pathname);
      return fetch(integrity ? new Request(req, { integrity }) : req).then(res => {
        if (res && res.ok && url.origin === self.location.origin) {
          const update = cacheResponseBestEffort(req, res);
          if (typeof event.waitUntil === 'function') event.waitUntil(update);
        }
        return res;
      }).catch(() => {
        if (req.destination === 'image') return caches.match('/favicon.ico');
        return Response.error();
      });
    })
  );
});
