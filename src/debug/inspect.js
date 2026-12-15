// Inspetor (modo depuração): com ele ligado, um clique em qualquer elemento da cena diz o que ele é, de onde vêm
// os dados, que camada o liga e onde o código o monta.
//
// Como cada malha se identifica:
//  - tag(obj, chave): chamada onde a malha é criada (engine/world.js, layers/lighting.js, life/…). Guarda a chave em
//    obj.userData.src e, da pilha de chamadas, o arquivo:linha de quem chamou — a linha em que a malha nasce.
//  - Mesh.part(chave) (engine/mesh.js): dentro de uma malha que junta várias coisas (a das vias tem pista, pintura,
//    parque, aeroporto…), marca onde cada parte começa no índice e a linha do worker que a monta. O clique acha a
//    parte pelo triângulo atingido.
//  - debug/catalog.js: o que cada chave é (nome, origem dos dados, camadas, pontos do código).
import * as THREE from 'three';
import { entryOf } from './catalog.js';

const SELF = import.meta.url;
const relPath = (url) => url.replace(/^\w+:\/\/[^/]*\//, '').replace(/\?.*$/, '');
const sites = new Map();
function callSite() {
  const fr = (new Error().stack || '').split('\n').map((l) => /(\w+:\/\/[^\s)]+?):(\d+):\d+\)?\s*$/.exec(l)).filter(Boolean);
  const f = fr.find((m) => m[1] !== SELF);
  return f ? relPath(f[1]) + ':' + f[2] : '';
}

/** etiqueta a malha `obj` com a chave do catálogo; `data` = a malha vinda do worker (traz as partes) */
export function tag(obj, key, data) {
  if (!obj) return obj;
  let s = sites.get(key);
  if (s === undefined) sites.set(key, (s = callSite()));
  obj.userData.src = key; obj.userData.site = s;
  if (data?.parts) obj.userData.parts = data.parts;
  return obj;
}

// discos com textura redonda: o canto transparente do quadrado não conta como clique
const DISC = new Set(['treeao', 'light:pool', 'parked:shadow', 'veh:shadow']);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const up = (o, k) => { for (let p = o; p; p = p.parent) if (p.userData[k] !== undefined) return p.userData[k]; return undefined; };

export function initInspector({ scene, camera, canvas, world, layers, active, panel, button }) {
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  ray.params.Line.threshold = 0.3; ray.params.Points.threshold = 0.6; ray.far = 60000;
  let on = false, down = null, root = null, shown = null;
  const files = new Map();   // arquivo → texto (para achar a linha das âncoras)
  fetch('/__root').then((r) => (r.ok ? r.text() : null)).then((t) => { if (t && !t.startsWith('<') && t.length < 400) root = t.trim().replace(/\\/g, '/'); }).catch(() => {});

  // realce do que foi clicado: cópia dos triângulos (nada compartilhado com a malha original)
  const hlMat = new THREE.MeshBasicMaterial({ color: '#ffe23a', transparent: true, opacity: 0.38, depthTest: false, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide });
  const hl = new THREE.Mesh(new THREE.BufferGeometry(), hlMat);
  hl.renderOrder = 2000; hl.frustumCulled = false; hl.visible = false; hl.matrixAutoUpdate = false; hl.userData.noInspect = true;
  const dot = new THREE.Mesh(new THREE.OctahedronGeometry(1), new THREE.MeshBasicMaterial({ color: '#ff3b6b', depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
  dot.renderOrder = 2001; dot.visible = false; dot.userData.noInspect = true;
  scene.add(hl, dot);

  // ---------------------------------------------------------------- raio
  // Sem intersectObjects: ele não olha `.visible`. E as malhas instanciadas (postes, carros) guardam de propósito
  // uma esfera de recorte que não é a delas (a do bloco) — para o raio, a esfera é recalculada e depois devolvida.
  function cast() {
    const hits = [];
    const visit = (o) => {
      if (!o.visible || o.userData.noInspect) return;
      if ((o.isMesh || o.isLine || o.isPoints) && o.geometry && !(o.isInstancedMesh && o.count === 0)) {
        const fix = o.isInstancedMesh || o.frustumCulled === false, g = o.geometry;
        const gs = g.boundingSphere, os = o.boundingSphere;
        if (fix) { g.boundingSphere = null; if (o.isInstancedMesh) o.boundingSphere = null; }
        let out = [];
        try { o.raycast(ray, out); } catch { /* geometria sem o que o raio precisa */ }
        if (fix) { if (gs) g.boundingSphere = gs; if (o.isInstancedMesh && os) o.boundingSphere = os; }
        if (DISC.has(up(o, 'src'))) out = out.filter((h) => !h.uv || Math.hypot(h.uv.x - 0.5, h.uv.y - 0.5) <= 0.5);
        if (out.length) { out.sort((a, b) => a.distance - b.distance); hits.push(out[0]); }
      }
      for (const c of o.children) visit(c);
    };
    visit(scene);
    return hits.sort((a, b) => a.distance - b.distance).map(describe);
  }

  function describe(h) {
    const o = h.object, key = up(o, 'src') ?? null, parts = o.userData.parts;
    const r = { o, d: h.distance, p: h.point, face: h.faceIndex ?? null, inst: h.instanceId ?? null, key, part: null, partSrc: '', range: null };
    if (parts && r.face != null) {
      const at = parts.at, i = r.face * 3; let a = 0, b = at.length - 1;
      while (a < b) { const m = (a + b + 1) >> 1; if (at[m] <= i) a = m; else b = m - 1; }
      r.part = parts.key[parts.ix[a]]; r.partSrc = parts.src[parts.ix[a]];
      r.range = [at[a], a + 1 < at.length ? at[a + 1] : (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count)];
    }
    r.entry = (r.part && r.part !== '?' && entryOf(r.part)) || (key && entryOf(key)) || null;
    r.base = key ? entryOf(key) : null;
    return r;
  }

  const surface = (r) => !!r.entry && !r.entry.top && (r.entry.over < 4.5 || DISC.has(r.key));
  // o elemento que está à vista no ponto clicado: o que é desenhado por cima de tudo; senão o mais perto — e, se
  // ele é um decalque do chão (pista, pintura, calçada, sombra), o que fica por cima entre os que estão colados nele
  function pick(hits, dir) {
    const tops = hits.filter((r) => r.entry?.top);
    if (tops.length) return tops.reduce((a, b) => (b.o.renderOrder > a.o.renderOrder ? b : a));
    const h0 = hits.find((r) => r.key !== 'sky') || hits[0];
    if (!h0 || !surface(h0)) return h0 || null;
    const tol = 0.6 / Math.max(0.08, Math.abs(dir.y));
    let best = h0;
    for (const r of hits) if (surface(r) && r.d - h0.d <= tol && Math.abs(r.p.y - h0.p.y) <= 0.6 && r.entry.over > best.entry.over) best = r;
    return best;
  }

  // ---------------------------------------------------------------- realce
  function soup(geo, start, end, mtx) {
    const P = geo.attributes.position, I = geo.index, n = Math.min(end - start, 600000), out = new Float32Array(n * 3), v = new THREE.Vector3();
    for (let k = 0; k < n; k++) {
      const i = I ? I.getX(start + k) : start + k;
      v.fromBufferAttribute(P, i); if (mtx) v.applyMatrix4(mtx);
      out[k * 3] = v.x; out[k * 3 + 1] = v.y; out[k * 3 + 2] = v.z;
    }
    return out;
  }
  function highlight(r) {
    hl.visible = false; dot.visible = false;
    if (!r) return;
    const o = r.o, g = o.geometry, total = g.index ? g.index.count : g.attributes.position.count;
    if (o.isMesh && r.key !== 'sky' && r.key !== 'ground') {
      const m = new THREE.Matrix4().copy(o.matrixWorld);
      let a = 0, b = total;
      if (o.isInstancedMesh) { const im = new THREE.Matrix4(); o.getMatrixAt(r.inst, im); m.multiply(im); }
      else if (r.range) [a, b] = r.range;
      else if (!r.key || total > 90000) { a = r.face * 3; b = a + 3; }   // sem etiqueta ou malha enorme: só o triângulo
      a = Math.max(0, Math.min(a, total)); b = Math.max(a, Math.min(b, total));
      hl.geometry.dispose();
      hl.geometry = new THREE.BufferGeometry();
      hl.geometry.setAttribute('position', new THREE.BufferAttribute(soup(g, a, b, m), 3));
      hl.visible = true;
    }
    dot.position.copy(r.p); dot.scale.setScalar(Math.max(0.08, r.d * 0.004)); dot.visible = true;
  }

  // ---------------------------------------------------------------- painel
  async function lineOf(file, anchor) {
    let t = files.get(file);
    if (t === undefined) { t = fetch('/' + file).then((r) => (r.ok ? r.text() : '')).catch(() => ''); files.set(file, t); }
    const s = await t, i = s.indexOf(anchor);
    if (i < 0) return 0;
    let n = 1; for (let k = s.indexOf('\n'); k >= 0 && k < i; k = s.indexOf('\n', k + 1)) n++;
    return n;
  }
  const codeLink = (file, line) => {
    const txt = file + (line ? ':' + line : '');
    return root ? `<a class="in-code" href="vscode://file/${encodeURI(root)}/${encodeURI(file)}${line ? ':' + line : ''}" title="Abrir no VS Code">${esc(txt)}</a>` : `<code class="in-code" title="Clique para copiar">${esc(txt)}</code>`;
  };
  const siteLink = (s) => { const m = /^(.*):(\d+)$/.exec(s || ''); return m ? codeLink(m[1], +m[2]) : ''; };
  function layerRow(id) {
    const l = layers.list.find((x) => x.id === id);
    if (!l) return `<div class="in-layer"><span class="in-led off"></span>${esc(id)} <small>(fora da lista de camadas)</small></div>`;
    const isOn = layers.on.has(id);
    return `<div class="in-layer"><span class="in-led ${isOn ? '' : 'off'}"></span><b>${esc(l.name)}</b> <small>${esc(l.group || '')} · id <code>${esc(id)}</code> · ${isOn ? 'ligada' : 'desligada'}${l.hidden ? ' · fora do painel de camadas' : ''}</small></div>`;
  }
  const hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
  function colorAt(r) {
    const o = r.o, g = o.geometry, C = g.attributes.color;
    if (o.isInstancedMesh && o.instanceColor && r.inst != null) return hex(o.instanceColor.getX(r.inst), o.instanceColor.getY(r.inst), o.instanceColor.getZ(r.inst));
    if (!C || r.face == null) return '';
    const i = g.index ? g.index.getX(r.face * 3) : r.face * 3;
    return hex(C.getX(i), C.getY(i), C.getZ(i));
  }
  const label = (r) => r.entry?.n || (r.key ? `etiqueta "${r.key}"` : `${r.o.type} sem etiqueta`);

  async function show(r, hits) {
    shown = { r, hits };
    highlight(r);
    if (!r) { panel.querySelector('.in-body').innerHTML = '<p class="in-empty">Nada sob o cursor.</p>'; return; }
    window.$insp = r.o;   // para olhar no console do navegador
    const e = r.entry, o = r.o, mat = Array.isArray(o.material) ? o.material[0] : o.material;
    const refs = [];   // [rótulo, arquivo, linha]
    const split = (s) => { const m = /^(.*):(\d+)$/.exec(s || ''); return m ? [m[1], +m[2]] : null; };
    const site = split(up(o, 'site')), psite = split(r.partSrc);
    if (psite) refs.push(['esta parte é montada em', ...psite]);
    if (site) refs.push(['malha criada em', ...site]);
    for (const [what, file, anchor] of e?.code || []) refs.push([what, file, await lineOf(file, anchor)]);
    const code = refs.map(([w, f, l]) => [w, codeLink(f, l)]);
    if (shown.r !== r) return;   // outro clique chegou enquanto as linhas eram procuradas
    const ll = world.toLngLat ? world.toLngLat(r.p.x, r.p.z) : null, lng = ll && (ll.lng ?? ll[0]), lat = ll && (ll.lat ?? ll[1]);
    const col = colorAt(r), chunk = up(o, 'chunk');
    const tris = (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
    const det = [
      ['objeto', `${o.type}${o.isInstancedMesh ? ` · instância ${r.inst} de ${o.count}` : ''}${o.isMesh ? ` · triângulo ${r.face} de ${Math.floor(tris)}` : ''}`],
      ['material', `${mat?.type || '?'}${mat?.transparent ? ' · transparente' : ''}${mat?.depthTest === false ? ' · sem teste de profundidade' : ''}${mat?.polygonOffset ? ` · polygonOffset ${mat.polygonOffsetFactor}` : ''} · renderOrder ${o.renderOrder}`],
      ['etiqueta', `<code>${esc(r.key ?? '—')}</code>${r.part ? ` · parte <code>${esc(r.part)}</code>` : ''}`],
      chunk ? ['bloco', `<code>${esc(chunk)}</code> (z/x/y do tile)`] : null,
      col ? ['cor do vértice', `<span class="in-sw" style="background:${col}"></span><code>${col}</code> <small>(linear)</small>`] : null,
      ['posição', `x ${r.p.x.toFixed(1)} · y ${r.p.y.toFixed(2)} · z ${r.p.z.toFixed(1)}${lat != null ? `<br>lat ${(+lat).toFixed(6)}, lng ${(+lng).toFixed(6)}` : ''}`],
      ['distância', `${r.d.toFixed(1)} m`],
    ].filter(Boolean);
    // prompt pronto para colar no assistente de código: leva direto ao ponto do código que desenha o que foi clicado
    const onOff = (ids) => (ids || []).map((id) => `${layers.list.find((x) => x.id === id)?.name || id} (${id}, ${layers.on.has(id) ? 'ligada' : 'desligada'})`).join('; ');
    const cp = camera.position, cd = camera.getWorldDirection(new THREE.Vector3());
    const others0 = hits.filter((x) => x !== r && label(x) !== label(r)).map((x) => `${label(x)} [${x.part || x.key || '?'}] a ${x.d.toFixed(1)} m`);
    shown.prompt = (want) => [
      `Quero uma correção neste elemento do mapsgame, apontado com o inspetor (src/debug/inspect.js):`,
      ``,
      `O QUE CORRIGIR: ${want || '<descreva aqui>'}`,
      ``,
      `Elemento: ${label(r)}${r.part && r.base && r.base !== e ? ` — parte da malha "${r.base.n}"` : ''}`,
      `Etiqueta: ${r.key ?? 'sem etiqueta'}${r.part ? ` · parte: ${r.part}` : ''}`,
      `Origem dos dados: ${e?.from || 'desconhecida'}`,
      `Camada: ${e ? (e.layer?.length ? onOff(e.layer) : 'base (sempre ligado)') : 'desconhecida'}${e?.rel?.length ? `\nCamadas que mudam o elemento: ${onOff(e.rel)}` : ''}`,
      ``,
      `Onde está no código (comece pelo primeiro):`,
      ...(refs.length ? refs.map(([w, f, l]) => `- ${f}${l ? ':' + l : ''} — ${w}`) : ['- sem etiqueta: procurar onde o objeto é criado']),
      ``,
      `Ponto exato clicado:`,
      chunk ? `- bloco (tile z/x/y): ${chunk} — posição dentro do bloco: use world.tileBox(z, x, y) e subtraia x0/z0` : null,
      `- mundo: x ${r.p.x.toFixed(2)}, y ${r.p.y.toFixed(2)}, z ${r.p.z.toFixed(2)} (metros)`,
      lat != null ? `- lat ${(+lat).toFixed(7)}, lng ${(+lng).toFixed(7)}` : null,
      `- objeto: ${o.type}${o.isInstancedMesh ? `, instância ${r.inst} de ${o.count}` : ''}${o.isMesh && r.face != null ? `, triângulo ${r.face}` : ''}${col ? `, cor do vértice ${col} (linear)` : ''}`,
      `- material: ${mat?.type || '?'}, renderOrder ${o.renderOrder}${mat?.polygonOffset ? `, polygonOffset ${mat.polygonOffsetFactor}` : ''}${mat?.depthTest === false ? ', sem teste de profundidade' : ''}`,
      `- câmera: pos (${cp.x.toFixed(1)}, ${cp.y.toFixed(1)}, ${cp.z.toFixed(1)}), direção (${cd.x.toFixed(3)}, ${cd.y.toFixed(3)}, ${cd.z.toFixed(3)}), a ${r.d.toFixed(1)} m do ponto`,
      others0.length ? `- também no mesmo raio: ${others0.join('; ')}` : null,
    ].filter((l) => l !== null).join('\n');
    const others = hits.filter((x) => x !== r);
    const seen = new Set([label(r)]), rest = [];
    for (const x of others) { const n = label(x); if (!seen.has(n)) { seen.add(n); rest.push(x); } }
    const layerHtml = e ? ((e.layer?.length ? e.layer.map(layerRow).join('') : '<div class="in-layer"><span class="in-led"></span><b>Base</b> <small>sempre ligado, nenhuma camada desliga</small></div>')
      + (e.rel?.length ? `<div class="in-sub">Camadas que mudam este elemento</div>${e.rel.map(layerRow).join('')}` : '')) : '<div class="in-layer"><small>sem entrada no catálogo (src/debug/catalog.js)</small></div>';
    panel.querySelector('.in-body').innerHTML = `
      <div class="in-name">${esc(label(r))}</div>
      ${r.part && r.base && r.base !== e ? `<div class="in-of">parte da malha: ${esc(r.base.n)}</div>` : ''}
      ${e?.note ? `<div class="in-of">${esc(e.note)}</div>` : ''}
      <div class="lp-group">Prompt para correção</div>
      <textarea class="in-want" rows="2" placeholder="O que você quer corrigir neste ponto? (opcional)"></textarea>
      <div class="in-acts"><button type="button" class="in-copy">📋 Copiar prompt</button><button type="button" class="in-see">ver</button></div>
      <pre class="in-prompt hidden"></pre>
      <div class="lp-group">Origem dos dados</div><div class="in-txt">${esc(e?.from || 'desconhecida: a malha não tem entrada no catálogo')}</div>
      <div class="lp-group">Camada</div>${layerHtml}
      <div class="lp-group">Código</div>
      ${code.length ? code.map(([w, l]) => `<div class="in-row"><span>${esc(w)}</span>${l}</div>`).join('') : '<div class="in-txt">sem etiqueta: procure por onde este objeto é criado (veja <code>$insp</code> no console)</div>'}
      <div class="lp-group">Detalhes</div>
      ${det.map(([w, v]) => `<div class="in-row"><span>${w}</span><div>${v}</div></div>`).join('')}
      ${rest.length ? `<div class="lp-group">Também neste ponto (do mais perto ao mais longe)</div>${rest.map((x) => `<button type="button" class="in-other" data-i="${hits.indexOf(x)}">${esc(label(x))} <small>${x.d.toFixed(1)} m</small></button>`).join('')}` : ''}
      <div class="in-foot">O objeto clicado fica em <code>$insp</code> no console.</div>`;
  }

  panel.innerHTML = '<div class="lp-head"><b>🔎 Inspetor</b><button type="button" class="in-close" title="Sair do modo inspetor (I)">✕</button></div><div class="in-body"><p class="in-empty">Clique em qualquer coisa da cena: rua, prédio, árvore, carro, poste, água, céu…</p></div>';
  panel.querySelector('.in-close').addEventListener('click', () => set(false));
  // digitar no campo do prompt não pode acionar os atalhos do visualizador (WASD, I, L, T…)
  for (const t of ['keydown', 'keyup', 'keypress']) panel.addEventListener(t, (ev) => { if (ev.target.closest?.('.in-want')) ev.stopPropagation(); });
  panel.addEventListener('click', (ev) => {
    const b = ev.target.closest('.in-other');
    if (b && shown) { show(shown.hits[+b.dataset.i], shown.hits); return; }
    if (shown?.prompt && ev.target.closest('.in-copy, .in-see')) {
      const txt = shown.prompt(panel.querySelector('.in-want').value.trim()), pre = panel.querySelector('.in-prompt');
      pre.textContent = txt;
      if (ev.target.closest('.in-see')) { pre.classList.toggle('hidden'); return; }
      const btn = ev.target.closest('.in-copy'), done = (ok) => { btn.textContent = ok ? '✔ Copiado' : 'Copie o texto abaixo'; if (!ok) pre.classList.remove('hidden'); setTimeout(() => { btn.textContent = '📋 Copiar prompt'; }, 1800); };
      (navigator.clipboard?.writeText(txt) ?? Promise.reject()).then(() => done(true), () => done(false));
      return;
    }
    const c = ev.target.closest('code.in-code');
    if (c) navigator.clipboard?.writeText(c.textContent).catch(() => {});
  });

  canvas.addEventListener('pointerdown', (ev) => { down = on && ev.button === 0 && !ev.ctrlKey ? [ev.clientX, ev.clientY] : null; });
  canvas.addEventListener('pointerup', (ev) => {
    const d = down; down = null;
    if (!on || !d || ev.button !== 0 || Math.hypot(ev.clientX - d[0], ev.clientY - d[1]) > 5 || (active && !active())) return;
    const rc = canvas.getBoundingClientRect();
    ndc.set(((ev.clientX - rc.left) / rc.width) * 2 - 1, -((ev.clientY - rc.top) / rc.height) * 2 + 1);
    camera.updateMatrixWorld();
    ray.setFromCamera(ndc, camera);
    const hits = cast();
    show(pick(hits, ray.ray.direction), hits);
  });

  function set(v) {
    on = !!v;
    panel.classList.toggle('hidden', !on);
    button?.classList.toggle('active', on);
    if (on) document.body.dataset.inspect = '1'; else { delete document.body.dataset.inspect; highlight(null); shown = null; }
  }
  return { toggle: () => set(!on), set, get on() { return on; } };
}
