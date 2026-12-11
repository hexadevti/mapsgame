// Cache de rede permanente: tudo o que vem de fora (tiles, pmtiles, relevo, satélite, LiDAR, bibliotecas)
// é baixado uma vez e depois servido daqui, inclusive sem internet. O código do próprio app (mesma origem)
// não passa pela cache, para que editar o código continue funcionando sem limpar nada.
//
// Pedidos com Range (pmtiles) são guardados por faixa: a chave é a URL + "__mgrange=a-b", e a resposta volta
// como 206. As respostas ficam guardadas como 200 (a Cache API não aceita 206).
// Exportar/importar: src/netcache.js.

const CACHE = 'mg-net-v1';
const RANGE_KEY = '__mgrange';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

function rangeKey(url, range) {
  return `${url}${url.includes('?') ? '&' : '?'}${RANGE_KEY}=${range}`;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin || !url.protocol.startsWith('http')) return;
  e.respondWith(handle(e, req));
});

async function handle(e, req) {
  const range = /^bytes=(\d+-\d+)$/.exec(req.headers.get('range') || '')?.[1];
  const key = range ? rangeKey(req.url, range) : req.url;
  const cache = await caches.open(CACHE);
  const hit = await cache.match(key);
  if (hit) return range ? as206(hit, range) : hit;

  // sempre em modo cors: <link>/<script> sem crossorigin dariam resposta opaca, que não dá para exportar
  const headers = range ? { Range: `bytes=${range}` } : {};
  const res = await fetch(req.url, { mode: 'cors', credentials: 'omit', headers });
  if (range ? res.status === 206 : res.ok) {
    const body = await res.clone().arrayBuffer();
    const keep = new Headers({ 'content-type': res.headers.get('content-type') || 'application/octet-stream' });
    const stored = res.status === 204 ? new Response(null, { status: 204, headers: keep }) : new Response(body, { status: 200, headers: keep });
    e.waitUntil(cache.put(key, stored));
  }
  return res;
}

function as206(hit, range) {
  const [a, b] = range.split('-').map(Number);
  const headers = new Headers(hit.headers);
  headers.set('content-range', `bytes ${a}-${b}/*`);
  return new Response(hit.body, { status: 206, headers });
}
