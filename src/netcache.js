// Cache offline: registra o Service Worker (sw.js), que guarda tudo o que vem de fora, e põe no Menu um painel
// para ver o tamanho da cache e exportar, importar ou limpar.
//
// Arquivo .mgcache: "MGCACHE1" | uint32 LE (tamanho do índice) | índice JSON | corpos concatenados.
// Índice: { v: 1, created, entries: [[url, status, contentType, bytes], ...] }, na mesma ordem dos corpos.

import { clearChunks } from './engine/chunkstore.js';
import { REGIONS, around, plan, AVG_BYTES } from './engine/region.js';

const CACHE = 'mg-net-v1';
const MAGIC = 'MGCACHE1';

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(new URL('../sw.js', import.meta.url), { scope: new URL('../', import.meta.url).pathname })
    .catch((e) => console.warn('cache offline indisponível:', e));
  navigator.storage?.persist?.(); // pede para o navegador não apagar a cache quando faltar espaço
}

const mb = (n) => `${(n / 1048576).toFixed(n < 104857600 ? 1 : 0)} MB`;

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

export const clearCache = () => Promise.all([caches.delete(CACHE), clearChunks()]); // rede + blocos montados

// ---------------------------------------------------------------- painel no Menu
const panel = document.querySelector('#menu .panel');
if (panel && 'caches' in window) {
  const box = document.createElement('details');
  box.className = 'help';
  box.innerHTML = `<summary>💾 Cache offline</summary>
    <p class="sub" style="margin:8px 0">Tudo o que é baixado (mapa, prédios, relevo, satélite) fica guardado neste navegador e
    não é baixado de novo. Exporte para um arquivo para levar a outra máquina ou guardar.</p>
    <p id="nc-stats" style="margin:6px 0">…</p>
    <div id="nc-row" style="display:flex;gap:8px;flex-wrap:wrap">
      <button type="button" id="nc-export">Exportar arquivo</button>
      <button type="button" id="nc-import">Importar arquivo</button>
      <button type="button" id="nc-clear">Limpar</button>
      <input type="file" id="nc-file" accept=".mgcache" hidden />
    </div>
    <p style="margin:14px 0 6px"><strong>Baixar uma região inteira</strong></p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <select id="nc-region"></select>
      <label><input type="checkbox" id="nc-ov" /> Prédios Overture</label>
      <label title="Usada pelas camadas Vegetação (satélite) e Chão pela foto. É a maior parte do download, e os termos da Esri não permitem distribuir cópia."><input type="checkbox" id="nc-sat" /> Foto de satélite</label>
    </div>
    <p id="nc-est" style="margin:6px 0;color:#9fb3d8">…</p>
    <div style="display:flex;gap:8px;align-items:center">
      <button type="button" id="nc-go">Baixar região</button>
      <progress id="nc-bar" max="1" value="0" style="flex:1" hidden></progress>
    </div>
    <p id="nc-prog" style="margin:6px 0"></p>`;
  const help = panel.querySelector('.help');
  if (help) help.before(box); else panel.append(box);
  const $ = (id) => box.querySelector('#' + id);
  const say = (t) => { $('nc-stats').textContent = t; };
  const refresh = async () => { const s = await stats(); say(`${s.count} arquivos · ${mb(s.bytes)} em disco`); };
  const busy = async (fn) => {
    $('nc-row').querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try { const r = await fn(); await refresh(); if (r) say(`${$('nc-stats').textContent} · ok: ${r.count} arquivos (${mb(r.bytes)})`); }
    catch (e) { say(`erro: ${e.message}`); }
    finally { $('nc-row').querySelectorAll('button').forEach((b) => { b.disabled = false; }); }
  };
  $('nc-export').onclick = () => busy(() => exportCache(say));
  $('nc-import').onclick = () => $('nc-file').click();
  $('nc-file').onchange = () => { const f = $('nc-file').files[0]; $('nc-file').value = ''; if (f) busy(() => importCache(f, say)); };
  $('nc-clear').onclick = () => { if (confirm('Apagar toda a cache offline?')) busy(async () => { await clearCache(); localStorage.removeItem('mapsgame.prefetch.v1'); }); };
  const estimate = regionUI($, refresh);
  box.addEventListener('toggle', () => { if (box.open) { refresh(); estimate(); } });
  refresh();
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
