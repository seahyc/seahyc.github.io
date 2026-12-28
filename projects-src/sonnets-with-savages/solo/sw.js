// Service worker: cache-first for Hugging Face model files so the ~1 GB Gemma
// weights survive page refreshes and browser restarts. The page's customCache
// only covers transformers.js's own fetches; onnxruntime-web fetches the big
// .onnx / .onnx_data files itself and bypasses that. The SW catches everything.

const CACHE = 'hf-models-v1';
const HF_HOSTS = ['huggingface.co', 'cdn-lfs.huggingface.co', 'cdn-lfs.hf.co', 'hf.co'];

self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!HF_HOSTS.some(h => url.hostname === h || url.hostname.endsWith('.' + h))) return;
  if (event.request.method !== 'GET') return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Ignore Range and other request variants — store one canonical copy per URL.
    const hit = await cache.match(event.request, { ignoreVary: true, ignoreSearch: false });
    if (hit) {
      // If the original request had a Range header, slice the cached full body.
      const range = event.request.headers.get('range');
      if (range) return rangeResponse(hit, range);
      return hit;
    }
    // Always fetch the full file (no Range) so what we cache is complete.
    const fetchReq = new Request(event.request.url, {
      method: 'GET',
      credentials: 'omit',
      mode: 'cors',
      redirect: 'follow',
    });
    const resp = await fetch(fetchReq);
    if (resp.ok && resp.status === 200) {
      try { await cache.put(event.request.url, resp.clone()); } catch (e) { /* quota etc */ }
    }
    const range = event.request.headers.get('range');
    if (range && resp.ok) return rangeResponse(resp.clone(), range);
    return resp;
  })());
});

async function rangeResponse(fullResp, rangeHeader) {
  const buf = await fullResp.arrayBuffer();
  const total = buf.byteLength;
  const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader || '');
  let start = m && m[1] ? parseInt(m[1], 10) : 0;
  let end = m && m[2] ? parseInt(m[2], 10) : total - 1;
  if (isNaN(start)) start = 0;
  if (isNaN(end) || end >= total) end = total - 1;
  const slice = buf.slice(start, end + 1);
  return new Response(slice, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': fullResp.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Length': String(slice.byteLength),
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
    },
  });
}
