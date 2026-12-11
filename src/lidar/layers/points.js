// Camada "Nuvem LiDAR" (tecla P): troca o modelo 3D gerado pelos pontos crus do LiDAR da Prefeitura (GeoSampa,
// EPT público). Esconde o mundo (world.root) e carrega, em volta do foco da câmera, os nós da árvore EPT com
// densidade decrescente pela distância: ~4,5 pts/m² perto (profundidade 9), ~1 pt/m² (8), mais ralo longe.
// Cor da ortofoto (RGB do próprio LiDAR). Desligar volta para o modelo 3D, que continua carregado por baixo.
import { fromUTM, toUTM } from '../utm.js';

const EPT = 'https://ept-m3dc-pmsp.s3.sa-east-1.amazonaws.com/';
const B = [300545, 7343491, -35718, 373463, 7416409, 37200]; // cubo EPT (E, N, Z mín / máx)
const SPAN = B[3] - B[0];
const DEG = Math.PI / 180;
// profundidade máxima pela distância (m) do foco até o quadrado do nó
const depthAt = (d) => (d < 180 ? 9 : d < 450 ? 8 : d < 1000 ? 7 : d < 2500 ? 6 : d < 6000 ? 5 : -1);
const BUDGET = 6e6; // pontos na memória

// ---------------------------------------------------------------- rede (fila curta, com novas tentativas)
const NET_MAX = 6; let busy = 0; const waitQ = [];
const slot = () => (busy < NET_MAX ? (busy++, Promise.resolve()) : new Promise((r) => waitQ.push(r)));
const free = () => { const n = waitQ.shift(); if (n) n(); else busy--; };
async function queued(job) {
  for (let t = 0; ; t++) {
    await slot();
    try { return await job(); } catch (e) { if (t >= 3 || /HTTP 4/.test(e.message)) throw e; } finally { free(); }
    await new Promise((r) => setTimeout(r, 500 * 2 ** t + Math.random() * 300));
  }
}

// ---------------------------------------------------------------- hierarquia EPT
const hier = new Map(), hierP = new Map();
function loadHier(key) {
  if (!hierP.has(key)) {
    hierP.set(key, queued(async () => {
      const r = await fetch(`${EPT}ept-hierarchy/${key}.json`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    }).then((j) => { for (const k in j) if (!(hier.get(k) > 0)) hier.set(k, j[k]); }).catch((e) => { hierP.delete(key); throw e; }));
  }
  return hierP.get(key);
}
async function wantedNodes(fe, fn) {
  await loadHier('0-0-0-0');
  const out = [];
  const walk = async (d, x, y, z) => {
    const key = `${d}-${x}-${y}-${z}`;
    let c = hier.get(key);
    if (c === undefined) return;
    if (c === -1) { try { await loadHier(key); } catch { return; } c = hier.get(key); }
    if (!(c > 0)) return;
    const s = SPAN / 2 ** d, e0 = B[0] + x * s, n0 = B[1] + y * s;
    const dx = Math.max(e0 - fe, 0, fe - e0 - s), dy = Math.max(n0 - fn, 0, fn - n0 - s);
    const dist = Math.hypot(dx, dy);
    if (d > depthAt(dist)) return;
    out.push({ key, d, n: c, dist, e: e0 + s / 2, nn: n0 + s / 2 });
    const kids = [];
    for (let k = 0; k < 8; k++) kids.push(walk(d + 1, 2 * x + (k & 1), 2 * y + ((k >> 1) & 1), 2 * z + (k >> 2)));
    await Promise.all(kids);
  };
  await walk(0, 0, 0, 0);
  return out;
}

// ---------------------------------------------------------------- descompressão (worker clássico com laz-perf)
let pool = null, jobId = 0;
function decode(key) {
  pool ||= Array.from({ length: 3 }, () => {
    const w = new Worker(new URL('../worker.js', import.meta.url));
    w.jobs = new Map();
    w.onmessage = (e) => { const j = w.jobs.get(e.data.id); w.jobs.delete(e.data.id); if (e.data.error) j.reject(new Error(e.data.error)); else j.resolve(e.data); };
    return w;
  });
  return queued(() => new Promise((resolve, reject) => {
    const w = pool.reduce((a, b) => (a.jobs.size <= b.jobs.size ? a : b)), id = ++jobId;
    w.jobs.set(id, { resolve, reject });
    w.postMessage({ id, url: `${EPT}ept-data/${key}.laz`, origin: [B[0], B[1]] });
  }));
}

// ---------------------------------------------------------------- camada
let group = null, mat = null, nodes = new Map(), last = null, walking = false, lastT = 0, total = 0, prevVis = true;

function sceneXZ(world, E, N) {
  const [lng, lat] = fromUTM(E, N);
  const my = (1 - Math.log(Math.tan(lat * DEG) + 1 / Math.cos(lat * DEG)) / Math.PI) / 2;
  return [((lng + 180) / 360 - world.mx0) * world.K, (my - world.my0) * world.K];
}

async function loadNode(ctx, nd) {
  const { THREE, world } = ctx, gen = world.generation;
  const r = await decode(nd.key);
  if (!group || world.generation !== gen || !nodes.has(nd.key)) return;
  const pos = r.pos, n = r.n;
  // UTM -> cena: afim pelo centro do nó (conforme nos dois sistemas; erro de mm em 1 km); nós grandes, ponto a ponto
  const [cx, cz] = sceneXZ(world, nd.e, nd.nn);
  if (nd.d >= 6) {
    const [ax, az] = sceneXZ(world, nd.e + 100, nd.nn), [bx, bz] = sceneXZ(world, nd.e, nd.nn + 100);
    const m00 = (ax - cx) / 100, m10 = (az - cz) / 100, m01 = (bx - cx) / 100, m11 = (bz - cz) / 100;
    const e0 = nd.e - B[0], n0 = nd.nn - B[1];
    for (let i = 0; i < n * 3; i += 3) {
      const de = pos[i] - e0, dn = -pos[i + 2] - n0;
      pos[i] = m00 * de + m01 * dn; pos[i + 2] = m10 * de + m11 * dn;
    }
  } else {
    for (let i = 0; i < n * 3; i += 3) {
      const [x, z] = sceneXZ(world, pos[i] + B[0], -pos[i + 2] + B[1]);
      pos[i] = x - cx; pos[i + 2] = z - cz;
    }
  }
  let rgb = false;
  for (let i = 0; i < Math.min(r.color.length, 3000); i++) if (r.color[i]) { rgb = true; break; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(rgb ? r.color : r.cls, 3, true));
  g.computeBoundingSphere();
  const p = new THREE.Points(g, mat);
  p.position.set(cx, 0, cz);
  p.frustumCulled = true;
  const rec = nodes.get(nd.key);
  rec.obj = p; rec.pts = n; total += n;
  group.add(p);
}

function drop(key) {
  const rec = nodes.get(key);
  nodes.delete(key);
  if (rec?.obj) { group.remove(rec.obj); rec.obj.geometry.dispose(); total -= rec.pts; }
}

async function refresh(ctx, fx, fz) {
  walking = true;
  try {
    const { world } = ctx;
    const ll = world.toLngLat(fx, fz), [fe, fn] = toUTM(ll.lng, ll.lat);
    const want = await wantedNodes(fe, fn);
    if (!group) return;
    want.sort((a, b) => a.dist - b.dist || a.d - b.d); // perto primeiro (os ancestrais do foco têm distância 0: grosso antes do fino)
    const keep = new Set();
    let sum = 0;
    for (const nd of want) { if (sum + nd.n > BUDGET) break; sum += nd.n; keep.add(nd.key); }
    for (const k of [...nodes.keys()]) if (!keep.has(k)) drop(k);
    for (const nd of want) {
      if (!keep.has(nd.key) || nodes.has(nd.key)) continue;
      nodes.set(nd.key, { obj: null, pts: 0 });
      loadNode(ctx, nd).catch((e) => { console.warn('[nuvem]', nd.key, e.message); nodes.delete(nd.key); });
    }
  } catch (e) { console.warn('[nuvem]', e.message); } finally { walking = false; }
}

export const pointsLayer = {
  id: 'lidarpts', group: 'Mundo', name: 'Nuvem LiDAR (P)', default: false,
  desc: 'troca o modelo 3D pelos pontos crus do LiDAR da Prefeitura, com a cor da ortofoto (tecla P alterna)',
  enable(ctx) {
    const { THREE, scene, world } = ctx;
    // ponto de ~0,6 m no mundo (espaçamento da profundidade 9), entre 1,5 e 22 px na tela
    if (!mat) {
      mat = new THREE.PointsMaterial({ vertexColors: true, size: 0.6, sizeAttenuation: true });
      mat.onBeforeCompile = (sh) => { sh.vertexShader = sh.vertexShader.replace('#include <fog_vertex>', 'gl_PointSize = clamp(gl_PointSize * projectionMatrix[1][1], 1.5, 22.0);\n#include <fog_vertex>'); };
    }
    group = new THREE.Group();
    scene.add(group);
    prevVis = world.root.visible;
    world.root.visible = false;
    last = null;
  },
  disable(ctx) {
    if (!group) return;
    for (const k of [...nodes.keys()]) drop(k);
    ctx.scene.remove(group);
    group = null; total = 0;
    ctx.world.root.visible = prevVis;
  },
  update(ctx) {
    if (!group || walking || ctx.world.K == null) return;
    const f = ctx.focus(), now = performance.now();
    if (last && Math.hypot(f.x - last.x, f.z - last.z) < 60 && now - lastT < 4000) return;
    last = { x: f.x, z: f.z }; lastT = now;
    refresh(ctx, f.x, f.z);
  },
  stats: () => ({ nodes: nodes.size, points: total }),
};
