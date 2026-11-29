// Camada "Mapa de origem das ruas": mostra, por cima do 3D, o dado de onde as ruas realistas são deduzidas — o
// eixo de cada via da camada `transportation` dos tiles vetoriais (OpenFreeMap / OpenMapTiles z14, dados do
// OpenStreetMap), sem nenhum tratamento. Cor = o que o OSM diz do nível (chão, ponte, túnel); espessura = classe.
// Clicar numa linha abre um painel com as etiquetas do OSM daquela via e, ao lado de cada uma, a regra que o
// motor (engine/roads.js) aplica a partir dela. O OSM não traz cota: altura de viaduto e profundidade de túnel
// saem do relevo (Terrarium) e das regras de gabarito/rampa, por isso aparecem como "estimadas".
import { decodeTile, clipLine } from '../engine/tiles.js';
import { classify, STYLE, section, drawn } from '../engine/roads.js';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
const Z = 14;              // zoom dos tiles de onde o motor tira as vias
const LIFT = 0.6;          // m acima do chão
const COL = { chao: 0x2fd3ff, bridge: 0xff8a1f, tunnel: 0xb46bff, ignorada: 0x8a8f99 };
const COL_TXT = { chao: 'no chão', bridge: 'ponte / viaduto (brunnel=bridge)', tunnel: 'túnel (brunnel=tunnel)', ignorada: 'não desenhada pelo motor' };

const st = { ctx: null, group: null, sel: null, selGroup: null, lines: [], tiles: new Map(), at: null, gen: -1, ui: null, pending: false, missing: 0, t: 0, down: null };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hex = (c) => '#' + c.toString(16).padStart(6, '0');

let templateP = null;
const template = () => (templateP ??= fetch(TILEJSON).then((r) => r.json()).then((j) => j.tiles[0]).catch((e) => { templateP = null; throw e; }));
function tile(x, y) {
  const k = `${x}/${y}`;
  if (!st.tiles.has(k)) {
    const p = template().then((t) => fetch(t.replace('{z}', Z).replace('{x}', x).replace('{y}', y)))
      .then(async (r) => (r.ok ? decodeTile(new Uint8Array(await r.arrayBuffer()), new Set(['transportation', 'transportation_name'])) : {}))
      .catch(() => { st.tiles.delete(k); return {}; });
    st.tiles.set(k, p);
    while (st.tiles.size > 30) st.tiles.delete(st.tiles.keys().next().value);
  }
  return st.tiles.get(k);
}

// o que o motor faz com a via (mesmas funções do motor, nada duplicado)
function status(p) {
  const key = classify(p), d = drawn(key, p);
  if (!d.ok && key && !STYLE[key].rail && p.brunnel === 'tunnel') return { key, cat: 'tunnel', why: d.why };
  if (!d.ok) return { key, cat: 'ignorada', why: key ? d.why : `classe "${p.class}${p.subclass ? '/' + p.subclass : ''}": ${d.why}` };
  return { key, cat: p.brunnel === 'bridge' ? 'bridge' : 'chao' };
}

function explain(ln) {
  const p = ln.p, s = ln.s, R = [];
  const row = (tag, val, rule) => R.push(`<tr><td><code>${esc(tag)}</code></td><td>${esc(val ?? '—')}</td><td>${rule}</td></tr>`);
  if (s.cat === 'ignorada') { row('class', p.class + (p.subclass ? '/' + p.subclass : ''), s.why); return R.join(''); }
  const sec = section(s.key, p), ow = p.oneway === 1 || p.oneway === -1;
  row('class', p.class + (p.subclass ? '/' + p.subclass : ''), `tipo <b>${s.key}</b>: define a largura da seção`);
  row('oneway', p.oneway ?? 0, ow ? 'mão única: uma das pistas de uma via dupla (cada sentido é uma linha no mapa)' : 'mão dupla: as duas pistas numa seção só');
  row('ramp', p.ramp ?? 0, p.ramp ? 'alça: seção de 1 faixa larga com acostamento' : 'via comum');
  R.push(`<tr><td></td><td></td><td>→ pista de <b>${sec.w} m</b> de largura constante</td></tr>`);
  row('(geometria)', `${ln.L.toFixed(0)} m`, `eixo suavizado: tangentes + curvas circulares no maior raio em que esta linha fica dentro do pavimento (afastamento ≤ ${(sec.w / 2).toFixed(2)} m; ${(sec.w / 4).toFixed(2)} m em entroncamento)`);
  if (s.cat === 'tunnel') row('brunnel', 'tunnel', s.why);
  if (s.cat === 'bridge') row('brunnel', 'bridge', 'ponte/viaduto: por enquanto desenhada no chão (greide e estrutura são a próxima fase)');
  row('layer', p.layer ?? 0, 'ainda não usado (vai decidir quem passa por cima no greide)');
  return R.join('');
}

// ---------------------------------------------------------------- interface
function makeUI() {
  const hud = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'src-hud' }));
  hud.innerHTML = `<div class="t">🗺️ Mapa de origem das ruas</div>
    <div class="m">eixos da camada <code>transportation</code> do OpenFreeMap (OSM, tile z14), como vieram — o 3D é deduzido destes atributos + relevo. Clique numa linha.</div>
    <div class="legend">${Object.entries(COL).map(([k, c]) => `<span><i style="background:${hex(c)}"></i>${COL_TXT[k]}</span>`).join('')}</div>
    <div class="n">carregando…</div>`;
  const panel = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'src-panel', className: 'hidden' }));
  st.ui = { hud, panel };
}

function select(ln) {
  st.sel = ln;
  buildSel();
  const P = st.ui.panel;
  if (!ln) { P.classList.add('hidden'); return; }
  const all = Object.entries(ln.p).map(([k, v]) => `${k}=${v}`).join('  ');
  P.classList.remove('hidden');
  P.innerHTML = `<div class="h"><strong style="color:${hex(COL[ln.s.cat])}">${esc(ln.name || '(sem nome no tile)')}</strong><button data-x title="Fechar">✕</button></div>
    <div class="m">${COL_TXT[ln.s.cat]} · tile ${Z}/${ln.tx}/${ln.ty}</div>
    <table>${'<tr><th>etiqueta OSM</th><th>valor</th><th>o que o motor conclui</th></tr>'}${explain(ln)}</table>
    <pre>${esc(all)}</pre>`;
  P.querySelector('[data-x]').addEventListener('click', () => select(null));
}

// ---------------------------------------------------------------- geometria
function ribbon(out, pts, w) {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], tx = b[0] - a[0], tz = b[2] - a[2], l = Math.hypot(tx, tz) || 1, nx = (-tz / l) * w / 2, nz = (tx / l) * w / 2;
    out.push(a[0] + nx, a[1], a[2] + nz, a[0] - nx, a[1], a[2] - nz, b[0] + nx, b[1], b[2] + nz, a[0] - nx, a[1], a[2] - nz, b[0] - nx, b[1], b[2] - nz, b[0] + nx, b[1], b[2] + nz);
  }
}
function meshOf(THREE, pos, color, opacity, order) {
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthTest: false, depthWrite: false, fog: false }));
  m.renderOrder = order; m.frustumCulled = false;
  return m;
}
function dispose(g) { if (!g) return; g.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); g.parent?.remove(g); }

async function build() {
  const { THREE, scene, cam, world } = st.ctx;
  st.pending = true;
  st.at = cam.pos.clone(); st.gen = world.generation;
  const ll = world.toLngLat(cam.pos.x, cam.pos.z), n = 2 ** Z;
  const cx = Math.floor((ll.lng + 180) / 360 * n), cy = Math.floor((1 - Math.log(Math.tan(ll.lat * Math.PI / 180) + 1 / Math.cos(ll.lat * Math.PI / 180)) / Math.PI) / 2 * n);
  const list = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) list.push([cx + dx, cy + dy]);
  const got = await Promise.all(list.map(([x, y]) => tile(x, y)));
  if (!st.ctx) return;
  const lines = [];
  let missing = 0;
  got.forEach((L, i) => {
    const [tx, ty] = list[i], T = L.transportation, N = L.transportation_name;
    if (!T) return;
    const box = world.tileBox(Z, tx, ty), E = T.extent, k = box.S / E;
    const toW = (q) => { const x = box.x0 + q[0] * k, z = box.z0 + q[1] * k, h = world.heightAt(x, z); if (h == null && Math.hypot(x - cam.pos.x, z - cam.pos.z) < 1200) missing++; return [x, (h ?? 0) + LIFT, z]; };
    // nomes: a camada transportation_name tem a geometria das vias com nome; casa pelo ponto mais perto
    const names = (N?.features || []).filter((f) => f.props.name).map((f) => ({ name: f.props.name + (f.props.ref ? ` (${f.props.ref})` : ''), g: f.geom.flat().map((q) => [q[0] * (E / N.extent), q[1] * (E / N.extent)]) }));
    for (const ft of T.features) {
      if (ft.type !== 2) continue;
      const s = status(ft.props);
      for (const run of ft.geom) for (const r of clipLine(run, E)) {
        let Lm = 0; for (let j = 1; j < r.length; j++) Lm += Math.hypot(r[j][0] - r[j - 1][0], r[j][1] - r[j - 1][1]) * k;
        const mid = r[r.length >> 1];
        let name = null, bd = 25 / k;
        for (const nm of names) for (const q of nm.g) { const d = Math.hypot(q[0] - mid[0], q[1] - mid[1]); if (d < bd) { bd = d; name = nm.name; } }
        lines.push({ p: ft.props, s, pts: r.map(toW), L: Lm, tx, ty, name });
      }
    }
  });
  st.missing = missing;
  dispose(st.group);
  const g = new THREE.Group(), byCol = new Map();
  for (const ln of lines) {
    const rank = ln.s.key ? STYLE[ln.s.key].rank : 0, w = ln.s.cat === 'ignorada' ? 0.8 : 1.4 + Math.max(0, rank) * 0.55;
    const c = COL[ln.s.cat]; let a = byCol.get(c); if (!a) byCol.set(c, (a = []));
    ribbon(a, ln.pts, ln.p.ramp ? w * 0.7 : w);
  }
  for (const [c, v] of byCol) g.add(meshOf(THREE, v, c, c === COL.ignorada ? 0.45 : 0.85, 995));
  scene.add(g); st.group = g; st.lines = lines; st.pending = false;
  const cnt = (c) => lines.filter((l) => l.s.cat === c).length;
  st.ui.hud.querySelector('.n').textContent = `${lines.length} trechos em 9 tiles z${Z}: ${cnt('chao')} no chão, ${cnt('bridge')} pontes, ${cnt('tunnel')} túneis, ${cnt('ignorada')} não desenhados`;
  if (st.sel) select(lines.find((l) => l.p === st.sel.p && l.tx === st.sel.tx && l.ty === st.sel.ty) || null);
}

function buildSel() {
  const { THREE, scene } = st.ctx;
  dispose(st.selGroup); st.selGroup = null;
  if (!st.sel) return;
  const g = new THREE.Group(), a = [];
  // a via inteira (todas as linhas do mesmo objeto do tile), mais grossa e branca
  for (const l of st.lines) if (l.p === st.sel.p && l.tx === st.sel.tx) ribbon(a, l.pts.map((q) => [q[0], q[1] + 0.1, q[2]]), 4);
  g.add(meshOf(THREE, a, 0xffffff, 0.9, 997));
  scene.add(g); st.selGroup = g;
}

// clique: a linha mais perto do cursor na tela (até 14 px)
function pick(cx, cy) {
  const { camera, THREE } = st.ctx, W = innerWidth, H = innerHeight, v = new THREE.Vector3(), u = new THREE.Vector3();
  let best = null, bd = 14;
  for (const ln of st.lines) for (let i = 0; i < ln.pts.length - 1; i++) {
    v.set(...ln.pts[i]).project(camera); u.set(...ln.pts[i + 1]).project(camera);
    if (v.z > 1 || u.z > 1) continue;
    const ax = (v.x + 1) / 2 * W, ay = (1 - v.y) / 2 * H, bx = (u.x + 1) / 2 * W, by = (1 - u.y) / 2 * H;
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / L));
    const d = Math.hypot(ax + dx * t - cx, ay + dy * t - cy);
    if (d < bd) { bd = d; best = ln; }
  }
  return best;
}
const onDown = (e) => { st.down = e.button === 0 ? [e.clientX, e.clientY] : null; };
const onUp = (e) => {
  if (e.button !== 0 || !st.down || !st.ctx?.active()) return;
  if (Math.hypot(e.clientX - st.down[0], e.clientY - st.down[1]) > 5) return;
  const ln = pick(e.clientX, e.clientY);
  if (ln || st.sel) select(ln);
};

export const sourceLayer = {
  id: 'road-source', group: 'Diagnóstico', name: 'Mapa de origem das ruas', default: false,
  desc: 'eixos das vias como vêm do OSM (ponte, túnel, chão), por cima do 3D; clique numa linha para ver as etiquetas e a regra que o motor tira de cada uma',
  enable(ctx) {
    st.ctx = ctx; makeUI(); st.at = null;
    ctx.renderer.domElement.addEventListener('pointerdown', onDown);
    ctx.renderer.domElement.addEventListener('pointerup', onUp);
  },
  disable(ctx) {
    ctx.renderer.domElement.removeEventListener('pointerdown', onDown);
    ctx.renderer.domElement.removeEventListener('pointerup', onUp);
    dispose(st.group); dispose(st.selGroup); st.group = st.selGroup = null; st.sel = null; st.lines = [];
    if (st.ui) for (const el of Object.values(st.ui)) el.remove();
    st.ui = null; st.ctx = null;
  },
  update(ctx, dt) {
    if (!st.ui) return;
    const shown = ctx.active();
    st.ui.hud.style.display = shown ? '' : 'none';
    if (!shown) st.ui.panel.classList.add('hidden'); else if (st.sel) st.ui.panel.classList.remove('hidden');
    if (st.pending) return;
    st.t += dt;
    // refaz ao andar ~800 m, ao recomeçar o cenário, ou (a cada 2 s) enquanto o chão de algum trecho não carregou
    const moved = !st.at || st.gen !== ctx.world.generation || Math.hypot(ctx.cam.pos.x - st.at.x, ctx.cam.pos.z - st.at.z) > 800;
    if (moved) st.tries = 0;
    if (moved || (st.missing && st.t > 2 && st.tries++ < 15)) { st.t = 0; build(); }
  },
};
