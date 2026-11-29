// Camada "Erros da validação": os achados de `npm run validate` (tools/validate/out/sao-paulo.json) aparecem no
// próprio mapa 3D. Cada achado perto da câmera ganha um feixe vertical (vermelho = erro, laranja = aviso) e um
// rótulo; as PEÇAS envolvidas (o eixo e a faixa de cada via, o triângulo que bloqueia a passagem) ficam
// destacadas por cima da malha. Clicar no rótulo seleciona o achado: as peças dele passam a aparecer através de
// qualquer obra e um painel mostra todos os dados, com um botão que copia o texto para colar na conversa.

const SRC = 'tools/validate/out/sao-paulo.json';
const RANGE = 700;       // m em volta da câmera com achados montados
const LABEL_R = 400;     // m até onde aparecem rótulos
const MAX_LABELS = 30;
const BEAM = 18;         // altura do feixe (m)
const SEV = { erro: 0xff2a1f, aviso: 0xffa000 };
const ROLE = { via: null, 'outra via': 0x00d0ff, 'dona da face': 0xd04dff, 'via no ponto': 0xffe14d, obstáculo: 0xff00c8 };
const ROLE_TXT = { via: 'via percorrida', 'outra via': 'outra via (dona do pavimento que atravessa)', 'dona da face': 'via dona da face/muro', 'via no ponto': 'via no ponto', obstáculo: 'obstáculo' };

let data = null, loading = null;
const st = { on: false, ctx: null, group: null, selGroup: null, at: null, gen: -1, items: [], labels: new Map(), sel: null, warn: false, t: 0, ui: null };

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function load() {
  loading ??= fetch(SRC, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))).then((j) => {
    data = j;
    data.all = [...j.sites.flatMap((s) => s.findings), ...j.loose].filter((f) => f.lat || f.lng);
    data.all.forEach((f, i) => { f.id = i + 1; });
    return j;
  });
  return loading;
}

// ---------------------------------------------------------------- interface (HUD, rótulos, painel)
function makeUI() {
  const hud = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'fd-hud' }));
  hud.innerHTML = '<span class="t">🚧 Erros da validação</span> <span class="n">carregando…</span> <label><input type="checkbox"> avisos</label>';
  hud.querySelector('input').addEventListener('change', (e) => { st.warn = e.target.checked; st.at = null; e.target.blur(); });
  const labels = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'fd-labels' }));
  const panel = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'fd-panel', className: 'hidden' }));
  st.ui = { hud, labels, panel };
}
function dropUI() {
  if (!st.ui) return;
  for (const el of Object.values(st.ui)) el.remove();
  st.ui = null; st.labels.clear();
}

/** texto do achado para colar na conversa (tudo o que é preciso para achar e reproduzir o caso) */
function report(f) {
  const L = [];
  L.push(`ACHADO DA VALIDAÇÃO #${f.id} — ${f.type} (${f.sev})`);
  L.push(`medida: ${f.d} — ${f.note}${f.n > 1 ? ` — ${f.n} ocorrências agrupadas` : ''}`);
  L.push(`ponto: ${f.lat},${f.lng}  cota ${f.y ?? '?'} m  tile ${f.tile ?? '?'}  local do tile ${f.loc ? f.loc.join(', ') : '?'} m${f.site ? `  local #${f.site} do relatório` : ''}`);
  for (const p of f.parts || []) {
    if (p.tri) { const ys = [p.tri[1], p.tri[4], p.tri[7]]; L.push(`- ${ROLE_TXT[p.r] || p.r}: ${p.what}, triângulo de cota ${Math.min(...ys)} a ${Math.max(...ys)} m; vértices rel. ao ponto [dx,y,dz]: ${JSON.stringify([p.tri.slice(0, 3), p.tri.slice(3, 6), p.tri.slice(6, 9)])}`); continue; }
    const pts = (p.p || []).flat(), ys = pts.map((q) => q[1]);
    let near = null, bd = Infinity;
    for (const q of pts) { const d = q[0] * q[0] + q[2] * q[2]; if (d < bd) { bd = d; near = q; } }
    L.push(`- ${ROLE_TXT[p.r] || p.r}: #${p.i} ${p.cls}${p.kind ? `/${p.kind}` : ''}${p.ramp ? '/alça' : ''} larg. ${p.w} m camada ${p.layer}${p.oneway ? ' mão única' : ''}; eixo a ${near ? Math.sqrt(bd).toFixed(1) : '?'} m do ponto, cota ${near ? near[1] : '?'}; cota do eixo em ±35 m: ${ys.length ? `${Math.min(...ys)} a ${Math.max(...ys)}` : '—'}`);
  }
  L.push(`abrir: ${location.origin}${location.pathname}?lat=${f.lat}&lng=${f.lng}&mark=1&mt=${encodeURIComponent(f.type)}`);
  L.push(`relatório: ${data.label}, gerado ${data.generated ? new Date(data.generated).toLocaleString('pt-BR') : '?'}`);
  return L.join('\n');
}

function select(f) {
  st.sel = f;
  buildSel();
  const p = st.ui.panel;
  if (!f) { p.classList.add('hidden'); return; }
  const txt = report(f);
  p.classList.remove('hidden');
  p.innerHTML = `<div class="h"><strong class="${f.sev}">${f.sev === 'erro' ? '🔴' : '🟠'} ${esc(f.type)}</strong><button data-x title="Fechar">✕</button></div>
    <div class="legend">${(f.parts || []).map((q) => `<span><i style="background:#${(ROLE[q.r] ?? SEV[f.sev]).toString(16).padStart(6, '0')}"></i>${esc(ROLE_TXT[q.r] || q.r)}${q.i != null && !q.tri ? ` #${q.i}` : ''}</span>`).join('')}</div>
    <pre>${esc(txt)}</pre>
    <div class="b"><button data-c>📋 Copiar dados</button><button data-g>🎯 Ir até</button><a href="relatorio.html">relatório</a></div>`;
  document.getElementById('mark-banner')?.remove(); // o painel substitui a faixa do link ?mark
  p.querySelector('[data-x]').addEventListener('click', () => select(null));
  p.querySelector('[data-g]').addEventListener('click', (e) => { e.currentTarget.blur(); goTo(f); });
  p.querySelector('[data-c]').addEventListener('click', async (e) => {
    const b = e.currentTarget; b.blur();
    let ok = true;
    try { await navigator.clipboard.writeText(txt); } catch {
      const r = document.createRange(); r.selectNodeContents(p.querySelector('pre'));
      const s = getSelection(); s.removeAllRanges(); s.addRange(r); ok = document.execCommand('copy');
    }
    b.textContent = ok ? '✅ Copiado' : 'Selecione e copie (Ctrl+C)';
    setTimeout(() => { b.textContent = '📋 Copiar dados'; }, 1800);
  });
}

function goTo(f) {
  const { cam } = st.ctx, it = st.items.find((o) => o.f === f) || place(f);
  const dx = cam.pos.x - it.x, dz = cam.pos.z - it.z, l = Math.hypot(dx, dz) || 1;
  cam.pos.set(it.x + (dx / l) * 40, it.y + 32, it.z + (dz / l) * 40);
  const tx = it.x - cam.pos.x, ty = it.y - cam.pos.y, tz = it.z - cam.pos.z;
  cam.heading = ((Math.atan2(tx, -tz) * 180) / Math.PI + 360) % 360;
  cam.pitch = (Math.asin(ty / Math.hypot(tx, ty, tz)) * 180) / Math.PI;
}

// ---------------------------------------------------------------- geometria
function place(f) {
  const { world } = st.ctx, p = world.fromLngLat(f.lng, f.lat);
  return { f, x: p.x, z: p.z, y: f.y ?? world.heightAt(p.x, p.z) ?? 0 };
}

/** faixa (largura w) seguindo um eixo [dx, y, dz] em volta de (ox, oz), dy acima dele */
function ribbon(out, run, ox, oz, w, dy) {
  for (let i = 0; i < run.length - 1; i++) {
    const a = run[i], b = run[i + 1], tx = b[0] - a[0], tz = b[2] - a[2], l = Math.hypot(tx, tz) || 1, nx = (-tz / l) * w / 2, nz = (tx / l) * w / 2;
    const A = [ox + a[0] + nx, a[1] + dy, oz + a[2] + nz], B = [ox + a[0] - nx, a[1] + dy, oz + a[2] - nz], C = [ox + b[0] + nx, b[1] + dy, oz + b[2] + nz], D = [ox + b[0] - nx, b[1] + dy, oz + b[2] - nz];
    out.push(...A, ...B, ...C, ...B, ...D, ...C);
  }
}

function partsGeometry(THREE, its, strong) {
  const band = new Map(), axis = new Map(), tris = [];
  const push = (m, c, v) => { let a = m.get(c); if (!a) m.set(c, (a = [])); a.push(...v); };
  for (const it of its) for (const p of it.f.parts || []) {
    if (p.tri) { const t = p.tri; tris.push(it.x + t[0], t[1] + 0.02, it.z + t[2], it.x + t[3], t[4] + 0.02, it.z + t[5], it.x + t[6], t[7] + 0.02, it.z + t[8]); continue; }
    const c = ROLE[p.r] ?? SEV[it.f.sev];
    for (const run of p.p || []) {
      const b = []; ribbon(b, run, it.x, it.z, p.w || 6, 0.12); push(band, c, b);
      const a = []; ribbon(a, run, it.x, it.z, strong ? 0.9 : 0.5, 0.35); push(axis, c, a);
    }
  }
  const g = new THREE.Group();
  const mesh = (pos, color, opacity, onTop) => {
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthTest: !onTop, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    m.renderOrder = onTop ? 998 : 990; m.frustumCulled = false; g.add(m);
  };
  for (const [c, v] of band) mesh(v, c, strong ? 0.3 : 0.22, strong);
  for (const [c, v] of axis) mesh(v, c, strong ? 0.95 : 0.8, strong);
  if (tris.length) {
    mesh(tris, ROLE.obstáculo, strong ? 0.75 : 0.5, true);
    const e = []; for (let i = 0; i < tris.length; i += 9) for (let k = 0; k < 3; k++) { const a = i + k * 3, b = i + ((k + 1) % 3) * 3; e.push(tris[a], tris[a + 1], tris[a + 2], tris[b], tris[b + 1], tris[b + 2]); }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(e, 3));
    const l = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, fog: false }));
    l.renderOrder = 999; l.frustumCulled = false; g.add(l);
  }
  return g;
}

function dispose(g) {
  if (!g) return;
  g.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  g.parent?.remove(g);
}

function build() {
  const { THREE, scene, cam, world } = st.ctx;
  dispose(st.group); st.group = null;
  st.at = cam.pos.clone(); st.gen = world.generation;
  for (const el of st.labels.values()) el.remove();
  st.labels.clear();
  const its = [];
  for (const f of data.all) {
    if (f.sev !== 'erro' && !st.warn) continue;
    const it = place(f);
    if (Math.hypot(it.x - cam.pos.x, it.z - cam.pos.z) <= RANGE) its.push(it);
  }
  st.items = its;
  const g = new THREE.Group();
  const pos = [], col = [];
  for (const it of its) {
    const c = new THREE.Color(SEV[it.f.sev] ?? 0xffffff);
    pos.push(it.x, it.y, it.z, it.x, it.y + BEAM, it.z); col.push(c.r, c.g, c.b, c.r, c.g, c.b);
  }
  if (pos.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const l = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.85, fog: false }));
    l.renderOrder = 999; l.frustumCulled = false; g.add(l);
  }
  g.add(partsGeometry(THREE, its, false));
  scene.add(g); st.group = g;
  const ne = its.filter((o) => o.f.sev === 'erro').length;
  st.ui.hud.querySelector('.n').textContent = `${ne} erros${st.warn ? ` · ${its.length - ne} avisos` : ''} a até ${RANGE} m — clique num rótulo`;
  if (st.sel) buildSel();
}

function buildSel() {
  const { THREE, scene } = st.ctx;
  dispose(st.selGroup); st.selGroup = null;
  if (!st.sel) return;
  const it = st.items.find((o) => o.f === st.sel) || place(st.sel);
  const g = partsGeometry(THREE, [it], true);
  const ring = new THREE.Mesh(new THREE.RingGeometry(2.2, 2.8, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthTest: false, fog: false, side: THREE.DoubleSide }));
  ring.position.set(it.x, it.y + 0.4, it.z); ring.renderOrder = 999; g.add(ring); g.userData.ring = ring;
  scene.add(g); st.selGroup = g;
}

// ---------------------------------------------------------------- rótulos (DOM projetado a cada quadro)
function updateLabels() {
  const { camera, cam, THREE } = st.ctx, box = st.ui.labels, W = innerWidth, H = innerHeight;
  const v = (st._v ??= new THREE.Vector3());
  const near = st.items.map((it) => ({ it, d: Math.hypot(it.x - cam.pos.x, it.y - cam.pos.y, it.z - cam.pos.z) })).filter((o) => o.d <= LABEL_R || o.it.f === st.sel).sort((a, b) => a.d - b.d);
  const show = new Set();
  for (const { it, d } of near) {
    if (show.size >= MAX_LABELS && it.f !== st.sel) continue;
    v.set(it.x, it.y + BEAM, it.z).project(camera);
    if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) continue;
    show.add(it.f);
    let el = st.labels.get(it.f);
    if (!el) {
      el = box.appendChild(Object.assign(document.createElement('button'), { className: `fd-l ${it.f.sev}` }));
      el.innerHTML = `<b>#${it.f.id}</b> ${esc(it.f.type.replace(/^motor: /, '⚙ '))} <small>${esc(it.f.d)}</small>`;
      el.title = `${it.f.type} — ${it.f.note}`;
      el.addEventListener('click', (e) => { e.currentTarget.blur(); select(st.sel === it.f ? null : it.f); });
      st.labels.set(it.f, el);
    }
    el.style.transform = `translate(${((v.x + 1) / 2) * W}px, ${((1 - v.y) / 2) * H}px) translate(-50%, -100%)`;
    el.style.opacity = Math.max(0.45, 1 - d / LABEL_R).toFixed(2);
    el.classList.toggle('sel', it.f === st.sel);
    el.style.zIndex = it.f === st.sel ? 2 : 1;
  }
  for (const [f, el] of st.labels) if (!show.has(f)) { el.remove(); st.labels.delete(f); }
}

export const findingsLayer = {
  id: 'findings', group: 'Diagnóstico', name: 'Erros da validação', default: false,
  desc: 'achados de npm run validate no mapa: feixe e rótulo em cada um, peças envolvidas destacadas; clique no rótulo para ver e copiar os dados',
  enable(ctx) {
    st.on = true; st.ctx = ctx; makeUI(); st.at = null;
    load().catch((e) => { if (st.ui) st.ui.hud.querySelector('.n').textContent = `sem relatório (${e.message}) — rode npm run validate`; });
  },
  disable() {
    st.on = false; dispose(st.group); dispose(st.selGroup); st.group = st.selGroup = null; st.sel = null; st.items = []; dropUI();
  },
  update(ctx, dt) {
    if (!data || !st.ui) return;
    const shown = ctx.active();
    st.ui.labels.style.display = st.ui.hud.style.display = shown ? '' : 'none';
    if (!st.at || st.gen !== ctx.world.generation || Math.hypot(ctx.cam.pos.x - st.at.x, ctx.cam.pos.z - st.at.z) > RANGE / 3) build();
    st.t += dt;
    if (st.selGroup) st.selGroup.userData.ring.scale.setScalar(1 + 0.15 * Math.sin(st.t * 4));
    if (shown) updateLabels();
  },
  /** seleciona o achado mais perto da origem do cenário (link ?mark do relatório), do tipo dado se houver */
  async focus(type) {
    await load();
    const its = data.all.filter((f) => !type || f.type === type).map(place).map((it) => ({ it, d: Math.hypot(it.x, it.z) })).sort((a, b) => a.d - b.d);
    if (!its.length || its[0].d > 30) return;
    const f = its[0].it.f;
    if (f.sev !== 'erro' && !st.warn) { st.warn = true; if (st.ui) st.ui.hud.querySelector('input').checked = true; }
    build();
    select(f);
  },
};
