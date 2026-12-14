// Cache em disco: registra o Service Worker (sw.js), que guarda tudo o que vem de fora, e monta o painel
// "Cache em disco" (botão na barra do visualizador e no Menu): o que está guardado por tipo (arquivos baixados de
// cada fonte e blocos montados), quanto ocupa, e exportar, importar, limpar (tudo ou um tipo) e baixar uma região.
//
// Arquivo .mgcache: "MGCACHE1" | uint32 LE (tamanho do índice) | índice JSON | corpos concatenados.
// Índice: { v: 1, created, entries: [[url, status, contentType, bytes], ...] }, na mesma ordem dos corpos.

import { REGIONS, around, plan, AVG_BYTES } from './engine/region.js';

const CACHE = 'mg-net-v1';
const MAGIC = 'MGCACHE1';

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(new URL('../sw.js', import.meta.url), { scope: new URL('../', import.meta.url).pathname })
    .catch((e) => console.warn('cache offline indisponível:', e));
  navigator.storage?.persist?.(); // pede para o navegador não apagar a cache quando faltar espaço
}

const mb = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : `${(n / 1048576).toFixed(n < 104857600 ? 1 : 0)} MB`);

export async function stats() {
  const keys = await (await caches.open(CACHE)).keys();
  const est = await navigator.storage?.estimate?.();
  return { count: keys.length, bytes: est?.usage ?? 0 };
}

/** Monta o arquivo .mgcache (Blob) com toda a cache. */
export async function buildExport(progress = () => {}) {
  const cache = await caches.open(CACHE);
  const keys = await cache.keys();
  const entries = [], blobs = [];
  let total = 0;
  for (let i = 0; i < keys.length; i++) {
    const res = await cache.match(keys[i]);
    if (!res) continue;
    const blob = await res.blob();
    entries.push([keys[i].url, res.status, res.headers.get('content-type') || '', blob.size]);
    blobs.push(blob);
    total += blob.size;
    if (i % 200 === 0) progress(`lendo ${i}/${keys.length} (${mb(total)})`);
  }
  const index = new TextEncoder().encode(JSON.stringify({ v: 1, created: new Date().toISOString(), entries }));
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, index.length, true);
  return { file: new Blob([MAGIC, len, index, ...blobs], { type: 'application/octet-stream' }), count: entries.length };
}

export async function exportCache(progress = () => {}) {
  const { file, count } = await buildExport(progress);
  const name = `mapsgame-${new Date().toISOString().slice(0, 10)}.mgcache`;
  progress(`gravando ${mb(file.size)}…`);

  if (window.showSaveFilePicker) {
    let handle;
    try {
      handle = await showSaveFilePicker({ suggestedName: name, types: [{ description: 'Cache do MapsGame', accept: { 'application/octet-stream': ['.mgcache'] } }] });
    } catch { return null; } // cancelado
    const w = await handle.createWritable();
    await w.write(file);
    await w.close();
  } else {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  return { count, bytes: file.size };
}

export async function importCache(file, progress = () => {}) {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (new TextDecoder().decode(head.subarray(0, 8)) !== MAGIC) throw new Error('não é um arquivo .mgcache');
  const ilen = new DataView(head.buffer).getUint32(8, true);
  const { entries } = JSON.parse(await file.slice(12, 12 + ilen).text());
  const cache = await caches.open(CACHE);
  let off = 12 + ilen;
  const jobs = entries.map(([url, status, type, n]) => {
    const at = off;
    off += n;
    return () => cache.put(url, new Response(status === 204 ? null : file.slice(at, at + n), { status, headers: { 'content-type': type } }));
  });
  for (let i = 0; i < jobs.length; i += 64) {
    await Promise.all(jobs.slice(i, i + 64).map((f) => f()));
    progress(`importando ${Math.min(i + 64, jobs.length)}/${jobs.length}`);
  }
  return { count: entries.length, bytes: file.size };
}

// ---------------------------------------------------------------- o que há em disco
// Cache de rede: cada arquivo é de uma fonte, reconhecida pelo endereço.
const SOURCES = [
  { id: 'mvt', name: 'Mapa vetorial', hint: 'ruas, água, uso do solo (OpenFreeMap)', color: '#4a84ff', test: (u) => u.includes('openfreemap.org') },
  { id: 'dem', name: 'Relevo', hint: 'altitudes do terreno (Terrarium)', color: '#3fbf8a', test: (u) => u.includes('elevation-tiles-prod') },
  { id: 'overture', name: 'Prédios Overture', hint: 'faixas de bytes do arquivo de prédios', color: '#c58af9', test: (u) => u.includes('overturemaps') },
  { id: 'sat', name: 'Foto de satélite', hint: 'vegetação e chão pela foto (Esri)', color: '#ffb648', test: (u) => u.includes('arcgisonline.com') },
  { id: 'lib', name: 'Bibliotecas', hint: 'three.js, MapLibre e outras (unpkg)', color: '#8ea6d6', test: (u) => u.includes('unpkg.com') },
  { id: 'other', name: 'Outros', hint: 'busca de lugares e o que mais vier de fora', color: '#5c6f94', test: () => true },
];
const CHUNKS = { id: 'chunks', name: 'Blocos montados', color: '#ef6f8f' };
const CHUNK_DIR = 'mg-chunks', CHUNK_MAX = 1500; // os mesmos de engine/chunkstore.js (que não é importado aqui: mexer nele invalida os blocos)
const sourceOf = (url) => SOURCES.find((s) => s.test(url)).id;

/** Mede a cache de rede por fonte. Os números de arquivos saem na hora; os tamanhos, aos poucos (`onStep`). */
export async function scanNet(onStep = () => {}, alive = () => true) {
  const cache = await caches.open(CACHE), keys = await cache.keys();
  const by = Object.fromEntries(SOURCES.map((s) => [s.id, { count: 0, bytes: 0 }]));
  const kinds = keys.map((k) => sourceOf(k.url));
  for (const k of kinds) by[k].count++;
  const r = { by, total: keys.length, measured: 0 };
  onStep(r);
  for (let i = 0; i < keys.length && alive(); i += 48) {
    const sizes = await Promise.all(keys.slice(i, i + 48).map(async (k) => { try { const res = await cache.match(k); return res ? (await res.blob()).size : 0; } catch { return 0; } }));
    sizes.forEach((n, j) => { by[kinds[i + j]].bytes += n; });
    r.measured = Math.min(keys.length, i + 48);
    if (i % 480 === 0) onStep(r);
  }
  onStep(r);
  return r;
}

/** Blocos montados (pasta privada do site): quantos, quanto ocupam e de que zoom. */
export async function scanChunks() {
  const r = { count: 0, bytes: 0, byZ: {} };
  try {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(CHUNK_DIR);
    for await (const [name, h] of d.entries()) {
      if (h.kind !== 'file') continue;
      const z = name.split('-')[1];
      r.count++; r.byZ[z] = (r.byZ[z] || 0) + 1;
      try { r.bytes += (await h.getFile()).size; } catch { /* sendo escrito agora */ }
    }
  } catch { /* ainda não há blocos */ }
  return r;
}

/** Apaga só os arquivos de uma fonte da cache de rede. */
export async function clearSource(id) {
  const cache = await caches.open(CACHE);
  let n = 0;
  for (const k of await cache.keys()) if (sourceOf(k.url) === id) { await cache.delete(k); n++; }
  return n;
}

// apaga os blocos um a um (a pasta fica: os workers continuam gravando nela)
export async function clearChunks() {
  try {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(CHUNK_DIR);
    const names = []; for await (const name of d.keys()) names.push(name);
    for (const name of names) await d.removeEntry(name).catch(() => {});
  } catch { /* não havia */ }
}

export const clearCache = () => Promise.all([caches.delete(CACHE), clearChunks()]); // rede + blocos montados

// ---------------------------------------------------------------- painel
if ('caches' in window) {
  const dash = document.createElement('div');
  dash.id = 'cache-dash'; dash.className = 'overlay hidden';
  dash.innerHTML = `<div class="panel">
    <div class="cd-head"><h2>💾 Cache em disco</h2><button type="button" id="cd-close" title="Fechar (Esc)">✕</button></div>
    <div class="cd-meter" id="cd-meter"></div>
    <p class="cd-note" id="cd-usage">…</p>
    <p class="cd-note" id="cd-persist"></p>

    <h3>O que está guardado</h3>
    <table class="cd-table">
      <thead><tr><th>Tipo</th><th class="num">Arquivos</th><th class="num">Tamanho</th><th></th></tr></thead>
      <tbody id="cd-rows"></tbody>
      <tfoot><tr><td>Total</td><td class="num" id="cd-tcount">…</td><td class="num" id="cd-tbytes">…</td><td></td></tr></tfoot>
    </table>
    <p class="cd-note" id="nc-stats"></p>

    <h3>Arquivo</h3>
    <p class="cd-note" style="margin:0 0 8px">Tudo o que é baixado fica guardado neste navegador e não é baixado de novo. Exporte para um arquivo
      para levar a outra máquina ou guardar.</p>
    <div class="cd-row" id="nc-row">
      <button type="button" id="nc-refresh">Medir de novo</button>
      <button type="button" id="nc-export">Exportar arquivo</button>
      <button type="button" id="nc-import">Importar arquivo</button>
      <button type="button" id="nc-clear" class="danger">Limpar tudo</button>
      <input type="file" id="nc-file" accept=".mgcache" hidden />
    </div>

    <h3>Baixar uma região inteira</h3>
    <div class="cd-row">
      <select id="nc-region"></select>
      <label><input type="checkbox" id="nc-ov" /> Prédios Overture</label>
      <label title="Usada pelas camadas Vegetação (satélite) e Gramados pela foto. É a maior parte do download, e os termos da Esri não permitem distribuir cópia."><input type="checkbox" id="nc-sat" /> Foto de satélite</label>
    </div>
    <p class="cd-note" id="nc-est">…</p>
    <div class="cd-row" style="margin-top:8px">
      <button type="button" id="nc-go">Baixar região</button>
      <progress id="nc-bar" max="1" value="0" style="flex:1" hidden></progress>
    </div>
    <p class="cd-note" id="nc-prog"></p>
  </div>`;
  document.body.append(dash);
  const $ = (id) => dash.querySelector('#' + id);
  const say = (t) => { $('nc-stats').textContent = t; };
  const ALL = [...SOURCES, CHUNKS];
  $('cd-rows').innerHTML = ALL.map((s) => `<tr data-id="${s.id}"><td><span class="dot" style="background:${s.color}"></span>${s.name}<small data-hint>${s.hint || ''}</small></td>
    <td class="num" data-count>…</td><td class="num" data-bytes>…</td><td><button type="button" data-clear>Limpar</button></td></tr>`).join('');
  const row = (id) => $('cd-rows').querySelector(`tr[data-id="${id}"]`);

  let run = 0, net = null, chunks = null;
  const paint = () => {
    const done = net && net.measured >= net.total, part = net && !done ? ` (medindo ${Math.floor((net.measured / Math.max(1, net.total)) * 100)}%)` : '';
    let count = 0, bytes = 0;
    for (const s of SOURCES) {
      const v = net?.by[s.id], tr = row(s.id);
      tr.querySelector('[data-count]').textContent = v ? v.count.toLocaleString('pt-BR') : '…';
      tr.querySelector('[data-bytes]').textContent = v ? (v.count ? mb(v.bytes) : '—') : '…';
      tr.querySelector('[data-clear]').disabled = !v?.count;
      if (v) { count += v.count; bytes += v.bytes; }
    }
    const tr = row('chunks');
    tr.querySelector('[data-count]').textContent = chunks ? chunks.count.toLocaleString('pt-BR') : '…';
    tr.querySelector('[data-bytes]').textContent = chunks ? (chunks.count ? mb(chunks.bytes) : '—') : '…';
    tr.querySelector('[data-clear]').disabled = !chunks?.count;
    tr.querySelector('[data-hint]').textContent = 'pedaços do cenário já prontos, que voltam do disco sem montar de novo'
      + (chunks?.count ? ` · ${Object.keys(chunks.byZ).sort().map((z) => `z${z}: ${chunks.byZ[z]}`).join(' · ')} · limite ${CHUNK_MAX.toLocaleString('pt-BR')}` : '');
    if (chunks) { count += chunks.count; bytes += chunks.bytes; }
    $('cd-tcount').textContent = count.toLocaleString('pt-BR');
    $('cd-tbytes').textContent = mb(bytes) + part;
    // barra: a parte de cada tipo no que está guardado
    $('cd-meter').innerHTML = bytes ? ALL.map((s) => { const b = s.id === 'chunks' ? chunks?.bytes : net?.by[s.id].bytes; return b ? `<i style="flex:${b} 0 0;background:${s.color}" title="${s.name}: ${mb(b)}"></i>` : ''; }).join('') : '';
  };
  const usage = async () => {
    const est = await navigator.storage?.estimate?.();
    $('cd-usage').textContent = est ? `${mb(est.usage || 0)} em uso neste navegador, de ${est.quota >= 1e9 ? `${(est.quota / 1e9).toFixed(1)} GB` : mb(est.quota || 0)} que ele permite (${(((est.usage || 0) / Math.max(1, est.quota)) * 100).toFixed(1)}%)` : '';
    const kept = await navigator.storage?.persisted?.();
    $('cd-persist').innerHTML = kept == null ? '' : kept ? '🔒 Armazenamento permanente: o navegador não apaga a cache sozinho.'
      : '⚠️ Armazenamento não permanente: o navegador pode apagar a cache se faltar espaço. <button type="button" id="cd-keep">Pedir permanente</button>';
    const b = $('cd-keep'); if (b) b.onclick = async () => { await navigator.storage.persist(); usage(); };
  };
  const refresh = async () => {
    const me = ++run, alive = () => me === run && !dash.classList.contains('hidden');
    usage();
    scanChunks().then((c) => { if (me === run) { chunks = c; paint(); } });
    try { await scanNet((r) => { if (me === run) { net = r; paint(); } }, alive); } catch (e) { say(`erro: ${e.message}`); }
    if (me === run) usage();
  };
  const busy = async (fn) => {
    run++; // para a medição em curso
    dash.querySelectorAll('#nc-row button, [data-clear]').forEach((b) => { b.disabled = true; });
    let note = '';
    try { const r = await fn(); note = r ? `ok: ${r.count.toLocaleString('pt-BR')} arquivos${r.bytes != null ? ` (${mb(r.bytes)})` : ''}` : ''; }
    catch (e) { note = `erro: ${e.message}`; }
    dash.querySelectorAll('#nc-row button').forEach((b) => { b.disabled = false; });
    say(note);
    await refresh();
  };
  const RESUME = 'mapsgame.prefetch.v1';
  $('cd-rows').addEventListener('click', (e) => {
    if (!e.target.matches('[data-clear]')) return;
    const id = e.target.closest('tr').dataset.id, s = ALL.find((x) => x.id === id);
    if (!confirm(`Apagar "${s.name}" da cache?`)) return;
    busy(async () => {
      if (id === 'chunks') { const n = chunks?.count || 0; await clearChunks(); return { count: n }; }
      localStorage.removeItem(RESUME); // o download de região recomeça do início (o que ainda está guardado volta na hora)
      return { count: await clearSource(id) };
    });
  });
  $('nc-refresh').onclick = () => { say(''); refresh(); };
  $('nc-export').onclick = () => busy(() => exportCache(say));
  $('nc-import').onclick = () => $('nc-file').click();
  $('nc-file').onchange = () => { const f = $('nc-file').files[0]; $('nc-file').value = ''; if (f) busy(() => importCache(f, say)); };
  $('nc-clear').onclick = () => { if (confirm('Apagar toda a cache em disco (arquivos baixados e blocos montados)?')) busy(async () => { await clearCache(); localStorage.removeItem(RESUME); }); };
  const estimate = regionUI($, refresh);

  const open = () => { dash.classList.remove('hidden'); net = chunks = null; paint(); say(''); refresh(); estimate(); };
  const close = () => { dash.classList.add('hidden'); run++; };
  $('cd-close').onclick = close;
  dash.addEventListener('mousedown', (e) => { if (e.target === dash) close(); });
  window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && !dash.classList.contains('hidden')) { e.stopImmediatePropagation(); close(); } }, true);
  // entradas: botão na barra do visualizador e no Menu
  document.getElementById('cache-btn')?.addEventListener('click', (e) => { e.currentTarget.blur(); open(); });
  const help = document.querySelector('#menu .panel .help');
  if (help) {
    const b = Object.assign(document.createElement('button'), { type: 'button', id: 'cache-menu-btn', textContent: '💾 Cache em disco' });
    b.addEventListener('click', open);
    help.before(b);
  }
}

// ---------------------------------------------------------------- baixar região (engine/region.js + engine/prefetch.js)
function regionUI($, refresh) {
  const RESUME = 'mapsgame.prefetch.v1', LAYERS = 'mapsgame.layers.v1';
  const q = new URLSearchParams(location.search), lat = parseFloat(q.get('lat')), lng = parseFloat(q.get('lng'));
  const opts = Object.entries(REGIONS).map(([k, r]) => [k, r.name, r.bbox]);
  if (Number.isFinite(lat) && Number.isFinite(lng)) opts.push(['here', 'Em volta do lugar atual (10 km)', around(lng, lat, 10)]);
  $('nc-region').innerHTML = opts.map(([k, n]) => `<option value="${k}">${n}</option>`).join('');
  try { const L = JSON.parse(localStorage.getItem(LAYERS) || '{}'); $('nc-ov').checked = L.overture ?? false; $('nc-sat').checked = (L.satveg ?? true) || (L.satground ?? true); /* padrões de layers/ */ } catch { /* sem dados */ }

  const current = () => {
    const bbox = opts.find(([k]) => k === $('nc-region').value)[2];
    const sources = { overture: $('nc-ov').checked, sat: $('nc-sat').checked };
    return { bbox, sources, sig: JSON.stringify([bbox, sources]) };
  };
  const resumeAt = (sig) => { try { const r = JSON.parse(localStorage.getItem(RESUME) || 'null'); return r?.sig === sig ? r.done : 0; } catch { return 0; } };
  const gb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
  const estimate = async () => {
    const { bbox, sources, sig } = current(), p = plan(bbox, sources);
    const bytes = Object.entries(p.count).reduce((a, [k, n]) => a + n * AVG_BYTES[k], 0);
    const quota = (await navigator.storage?.estimate?.())?.quota;
    const from = resumeAt(sig);
    $('nc-est').textContent = `${p.total.toLocaleString('pt-BR')} tiles (${Object.entries(p.count).map(([k, n]) => `${k} ${n.toLocaleString('pt-BR')}`).join(', ')})`
      + ` · cerca de ${gb(bytes)}${quota ? ` · limite de espaço do navegador ${gb(quota)}` : ''}${from ? ` · retoma em ${Math.floor((from / p.total) * 100)}%` : ''}`;
  };
  ['nc-region', 'nc-ov', 'nc-sat'].forEach((id) => $(id).addEventListener('change', estimate));

  let w = null, t0 = 0;
  $('nc-go').onclick = () => {
    if (w) { w.postMessage({ type: 'stop' }); $('nc-go').disabled = true; $('nc-prog').textContent += ' · parando…'; return; }
    const { bbox, sources, sig } = current(), from = resumeAt(sig);
    w = new Worker(new URL('./engine/prefetch.js', import.meta.url), { type: 'module' });
    t0 = performance.now();
    let first = null;
    $('nc-go').textContent = 'Parar'; $('nc-bar').hidden = false;
    ['nc-region', 'nc-ov', 'nc-sat'].forEach((id) => { $(id).disabled = true; });
    w.onmessage = (e) => {
      const m = e.data;
      first ??= { done: from, t: t0 };
      const rate = (m.done - first.done) / ((performance.now() - first.t) / 1000);
      const left = rate > 0 ? (m.total - m.done) / rate : 0;
      $('nc-bar').value = m.done / m.total;
      $('nc-prog').textContent = `${m.done.toLocaleString('pt-BR')} / ${m.total.toLocaleString('pt-BR')} tiles · ${gb(m.bytes)} baixados nesta sessão`
        + ` · ${rate.toFixed(0)} tiles/s${left ? ` · faltam ~${left > 5400 ? `${(left / 3600).toFixed(1)} h` : `${Math.ceil(left / 60)} min`}` : ''}${m.errors ? ` · ${m.errors} falhas` : ''}`;
      // retomada: no meio do caminho até PARALLEL tiles podem estar em voo, então guarda um pouco antes
      localStorage.setItem(RESUME, JSON.stringify({ sig, done: m.type === 'end' ? m.done : Math.max(0, m.done - 8) }));
      if (m.type === 'end') {
        w.terminate(); w = null;
        $('nc-go').textContent = 'Baixar região'; $('nc-go').disabled = false;
        ['nc-region', 'nc-ov', 'nc-sat'].forEach((id) => { $(id).disabled = false; });
        $('nc-prog').textContent += m.stopped ? ' · parado (clique em Baixar para continuar)' : m.errors ? ' · terminou com falhas (clique em Baixar de novo para tentar só o que falta)' : ' · região completa ✅';
        if (!m.stopped && m.errors) localStorage.removeItem(RESUME); // refazer do início: o que já está na cache volta na hora
        refresh(); estimate();
      }
    };
    w.onerror = (e) => { $('nc-prog').textContent = `erro: ${e.message}`; };
    w.postMessage({ type: 'start', bbox, sources, from });
  };
  estimate();
  return estimate;
}
