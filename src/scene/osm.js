// Download das ruas, sinalização e mobiliário urbano (árvores, postes, pontos de ônibus,
// bancos...) do OpenStreetMap via Overpass API.
// O servidor principal às vezes fica lento ou fora do ar: se não responde logo, entra um espelho em
// paralelo e vale a primeira resposta. As respostas ficam em cache no navegador.

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const TIMEOUT_MS = 60000;
const STAGGER_MS = 12000; // sem resposta nesse tempo, pede também ao próximo servidor
const CACHE = 'mapsgame-overpass-v1';
const CACHE_TTL = 7 * 24 * 3600e3;
// começa pelo servidor que respondeu da última vez
let preferred = Math.max(0, ENDPOINTS.indexOf(localStorage.getItem('mapsgame.overpass')));
const failedAt = new Map(); // servidor -> quando falhou: nos próximos 10 min vai para o fim da fila

// signal (AbortSignal, opcional): cancela as consultas (a câmera foi para outra área)
export async function fetchRoads(lng, lat, radius, onStatus = () => {}, signal = null) {
  const around = `(around:${Math.round(radius)},${lat.toFixed(6)},${lng.toFixed(6)})`;
  const query = `[out:json][timeout:60];
way["highway"]${around}->.w;
.w out body geom qt;
(
  node(w.w)["highway"~"^(traffic_signals|stop|give_way|crossing)$"];
  node(w.w)["traffic_calming"];
  node(w.w)["hazard"];
);
out body qt;
(
  node["natural"="tree"]${around};
  way["natural"="tree_row"]${around};
  node["highway"~"^(street_lamp|bus_stop)$"]${around};
  node["amenity"~"^(bench|waste_basket|bicycle_parking|recycling|waste_disposal)$"]${around};
  node["emergency"="fire_hydrant"]${around};
  node["shop"]${around};
  node["amenity"~"^(restaurant|cafe|fast_food|bar|pub|pharmacy|bank|fuel|ice_cream|clinic|dentist)$"]${around};
  way["amenity"="fuel"]${around};
  way["shop"]${around};
);
out body geom qt;`;
  return overpass(query, onStatus, 'ruas', signal);
}

/** Contornos dos prédios (e partes de prédios) com altura, andares, cores e formato do telhado. */
export async function fetchBuildings(lng, lat, radius, signal = null) {
  const around = `(around:${Math.round(radius)},${lat.toFixed(6)},${lng.toFixed(6)})`;
  const query = `[out:json][timeout:90];
(
  way["building"]${around};
  way["building:part"]${around};
  relation["building"]["type"="multipolygon"]${around};
  relation["building:part"]["type"="multipolygon"]${around};
);
out body geom qt;`;
  return overpass(query, () => {}, 'prédios', signal);
}

/** Áreas verdes (parques, praças, jardins, gramados, matas) e espelhos d'água. */
export async function fetchGreen(lng, lat, radius, signal = null) {
  const around = `(around:${Math.round(radius)},${lat.toFixed(6)},${lng.toFixed(6)})`;
  const query = `[out:json][timeout:60];
(
  way["leisure"~"^(park|garden|playground|pitch|dog_park|common)$"]${around};
  relation["leisure"~"^(park|garden)$"]${around};
  way["landuse"~"^(grass|recreation_ground|meadow|village_green|forest|cemetery|flowerbed)$"]${around};
  relation["landuse"~"^(grass|recreation_ground|forest)$"]${around};
  way["natural"~"^(wood|scrub|grassland|heath)$"]${around};
  relation["natural"~"^(wood|scrub)$"]${around};
  way["natural"="water"]${around};
  relation["natural"="water"]${around};
  way["waterway"="riverbank"]${around};
  way["landuse"~"^(reservoir|basin)$"]${around};
  way["natural"="coastline"]${around};
  way["waterway"~"^(river|canal)$"]${around};
);
out body geom qt;`;
  return overpass(query, () => {}, 'áreas verdes', signal);
}

async function overpass(query, onStatus, what, signal) {
  const key = await cacheKey(query);
  const hit = await cacheGet(key);
  if (hit) return hit;
  signal?.throwIfAborted();
  const json = await race(query, onStatus, what, signal);
  cachePut(key, json);
  return json;
}

function race(query, onStatus, what, signal) {
  const bad = (u) => performance.now() - (failedAt.get(u) ?? -Infinity) < 600e3;
  const rot = ENDPOINTS.map((_, i) => ENDPOINTS[(i + preferred) % ENDPOINTS.length]);
  const order = [...rot.filter((u) => !bad(u)), ...rot.filter(bad)];
  return new Promise((resolve, reject) => {
    const ctrls = [];
    let next = 0, failed = 0, done = false, stagger, lastError;
    // cancelado: fecha as conexões (o navegador limita quantas abre por servidor)
    signal?.addEventListener('abort', () => {
      if (done) return;
      done = true;
      clearTimeout(stagger);
      for (const c of ctrls) c.abort();
      reject(signal.reason ?? new DOMException('cancelado', 'AbortError'));
    }, { once: true });
    const launch = () => {
      clearTimeout(stagger);
      if (done || next >= order.length) return;
      const url = order[next++], host = new URL(url).host;
      onStatus(next === 1 ? `Baixando ${what} do OpenStreetMap (${host})…` : `Servidor lento, tentando também ${host}…`);
      const ctrl = new AbortController();
      ctrls.push(ctrl);
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      request(url, query, ctrl.signal).then((json) => {
        if (done) return;
        done = true;
        clearTimeout(stagger);
        for (const c of ctrls) if (c !== ctrl) c.abort();
        preferred = ENDPOINTS.indexOf(url);
        failedAt.delete(url);
        localStorage.setItem('mapsgame.overpass', url);
        resolve(json);
      }, (err) => {
        if (done) return;
        lastError = err.name === 'AbortError' ? new Error('tempo esgotado') : err;
        console.warn('Overpass falhou em', host, lastError);
        failedAt.set(url, performance.now());
        if (++failed === order.length) { done = true; reject(lastError); } else launch();
      }).finally(() => clearTimeout(timer));
      stagger = setTimeout(launch, STAGGER_MS);
    };
    launch();
  });
}

async function request(url, query, signal) {
  const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (!json.elements) throw new Error('resposta inválida');
  // estouro de tempo/memória no servidor vem com HTTP 200, um aviso em "remark" e a lista cortada
  if (/error/i.test(json.remark ?? '')) throw new Error(`resposta incompleta: ${json.remark}`);
  return json;
}

// ---- cache (Cache API; some sem erro se o navegador não tiver)
async function cacheKey(query) {
  const h = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(query));
  return `https://cache.mapsgame/overpass/${[...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
async function cacheGet(key) {
  try {
    const res = await (await caches.open(CACHE)).match(key);
    if (!res || Date.now() - Number(res.headers.get('x-saved')) > CACHE_TTL) return null;
    return await res.json();
  } catch { return null; }
}
async function cachePut(key, json) {
  try {
    await (await caches.open(CACHE)).put(key, new Response(JSON.stringify(json), {
      headers: { 'content-type': 'application/json', 'x-saved': String(Date.now()) },
    }));
  } catch (e) { console.warn('cache do Overpass:', e); }
}
