// Visualizador da nuvem de pontos LiDAR da Prefeitura de São Paulo (GeoSampa / M3DC, voo 2017).
// Lê direto o EPT público na AWS (s3://ept-m3dc-pmsp, EPSG:31983) com nível de detalhe por
// distância. Página independente do jogo: nada aqui é usado pelo mundo low-poly.
import * as THREE from 'three';
import { fromUTM, mercX, mercY } from './utm.js';
import { MZ, tileBox } from './roads-core.js';

const EPT = 'https://ept-m3dc-pmsp.s3.sa-east-1.amazonaws.com/';
const ORIGIN = [333000, 7394000]; // origem local (UTM 23S) perto do centro, para precisão em float32
const DEG = Math.PI / 180;
const FOV = 60;

// ---------------------------------------------------------------- cena
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d1117);
const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 200000);
const material = new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: true });
// Com a camada de ruas ligada, os pontos de solo (classe 2) são empurrados 3 m para trás ao longo do
// raio da câmera: mesma posição na tela, só a profundidade muda. A malha da rua (que está na mesma
// superfície) passa a vencer o teste de profundidade; prédios e árvores continuam a cobri-la.
const pushU = { value: 0 };
material.onBeforeCompile = (sh) => {
  sh.uniforms.uPush = pushU;
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nattribute float gnd;\nuniform float uPush;')
    .replace('#include <project_vertex>', 'vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );\n' +
      'mvPosition.xyz *= 1.0 + uPush * gnd / max( length( mvPosition.xyz ), 1.0 );\n' +
      'gl_Position = projectionMatrix * mvPosition;');
};
// luz só para as malhas (ruas); os pontos usam a cor da ortofoto direto
scene.add(new THREE.HemisphereLight(0xdde8ff, 0x6b6250, 1.6 * Math.PI));
const sun = new THREE.DirectionalLight(0xfff2dd, 1.4 * Math.PI);
sun.position.set(-0.5, 1, 0.35);
scene.add(sun);

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- câmera (como no app: estilo Roblox Studio)
const cam = { pos: new THREE.Vector3(330200 - ORIGIN[0], 1500, -(7392300 - ORIGIN[1])), heading: 40, pitch: -30 };
const GROUND = 760; // altitude média aproximada de SP, só para ancorar arrasto e zoom
function axes(heading, pitch) {
  const h = heading * DEG, p = pitch * DEG;
  const f = new THREE.Vector3(Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p));
  const r = new THREE.Vector3(Math.cos(h), 0, Math.sin(h));
  return { f, r, u: new THREE.Vector3().crossVectors(r, f) };
}
const tmpV = new THREE.Vector3();
function applyCamera() {
  camera.position.copy(cam.pos);
  camera.lookAt(tmpV.copy(cam.pos).add(axes(cam.heading, cam.pitch).f));
  camera.updateMatrixWorld();
}
const raycaster = new THREE.Raycaster();
function rayDir(x, y) {
  applyCamera();
  raycaster.setFromCamera(new THREE.Vector2((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1), camera);
  return raycaster.ray.direction.clone();
}
// ponto de referência sob o cursor: plano horizontal na altitude média
function anchorAt(x, y) {
  const d = rayDir(x, y), o = cam.pos;
  const t = d.y < -0.01 ? (o.y - GROUND) / -d.y : Math.max(200, o.y - GROUND) * 3;
  return o.clone().addScaledVector(d, Math.min(Math.max(t, 5), 40000));
}

let drag = null;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
canvas.addEventListener('pointerdown', (e) => {
  const mode = e.button === 2 ? 'look' : e.button === 1 || e.button === 0 ? 'pan' : null;
  if (!mode) return;
  e.preventDefault();
  drag = { mode, id: e.pointerId, x: e.clientX, y: e.clientY, anchor: mode === 'pan' ? anchorAt(e.clientX, e.clientY) : null };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  if (drag.mode === 'look') {
    cam.heading = (cam.heading + dx * 0.2 + 360) % 360;
    cam.pitch = Math.max(-89, Math.min(89, cam.pitch - dy * 0.2));
  } else {
    const dist = Math.max(5, drag.anchor.distanceTo(cam.pos));
    const k = (2 * Math.tan((FOV * DEG) / 2) * dist) / innerHeight;
    const { r, u } = axes(cam.heading, cam.pitch);
    cam.pos.addScaledVector(r, -dx * k).addScaledVector(u, dy * k);
    drag.anchor.addScaledVector(r, -dx * k).addScaledVector(u, dy * k);
  }
});
const endDrag = () => { drag = null; };
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const delta = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
  const a = anchorAt(e.clientX, e.clientY);
  const dir = a.clone().sub(cam.pos);
  const dist = dir.length();
  dir.normalize();
  let move = dist * (1 - Math.exp(delta * 0.0015));
  move = move > 0 ? Math.min(move, dist - 2) : Math.max(move, -5000);
  cam.pos.addScaledVector(dir, move);
}, { passive: false });

const keys = new Set();
addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  keys.add(e.code);
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); drag = null; });
function updateCam(dt) {
  const k = (c) => (keys.has(c) ? 1 : 0);
  const fwd = k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown');
  const side = k('KeyD') + k('ArrowRight') - k('KeyA') - k('ArrowLeft');
  const up = k('KeyE') - k('KeyQ');
  if (!fwd && !side && !up) return;
  const h = Math.max(20, cam.pos.y - GROUND);
  const speed = Math.min(4000, Math.max(30, h * 0.8)) * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 4 : 1);
  const { f, r } = axes(cam.heading, cam.pitch);
  cam.pos.addScaledVector(f, fwd * speed * dt).addScaledVector(r, side * speed * dt);
  cam.pos.y += up * speed * dt;
}

// ---------------------------------------------------------------- EPT: hierarquia e nós
let info = null;           // ept.json
const nodes = new Map();   // key -> nó
let colorMode = 'rgb';
let quality = 1;           // multiplica o tamanho mínimo projetado para refinar
let budget = 6_000_000;

function nodeFor(key, count) {
  const [d, x, y, z] = key.split('-').map(Number);
  const b = info.bounds, w = (b[3] - b[0]) / 2 ** d;
  const min = [b[0] + x * w, b[1] + y * w, b[2] + z * w];
  const c = [min[0] + w / 2, min[1] + w / 2, min[2] + w / 2];
  return {
    key, d, x, y, z, count, w,
    sphere: new THREE.Sphere(new THREE.Vector3(c[0] - ORIGIN[0], c[2], -(c[1] - ORIGIN[1])), (w / 2) * Math.sqrt(3)),
    state: 'idle', points: null, lastUsed: 0,
  };
}
const hierP = new Map();
function loadHierarchy(key) {
  let p = hierP.get(key);
  if (!p) {
    p = (async () => {
      const h = await (await fetch(`${EPT}ept-hierarchy/${key}.json`)).json();
      for (const [k, count] of Object.entries(h)) {
        const old = nodes.get(k);
        if (old && old.count !== -1) continue;
        if (old) old.count = count; else nodes.set(k, nodeFor(k, count));
      }
    })();
    p.catch((err) => { console.warn('hierarquia', key, err); hierP.delete(key); });
    hierP.set(key, p);
  }
  return p;
}
function children(n) {
  const out = [];
  for (let i = 0; i < 8; i++) {
    const k = `${n.d + 1}-${n.x * 2 + (i & 1)}-${n.y * 2 + ((i >> 1) & 1)}-${n.z * 2 + ((i >> 2) & 1)}`;
    const c = nodes.get(k);
    if (c) out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------- workers de descompressão
const workers = Array.from({ length: Math.min(6, Math.max(2, (navigator.hardwareConcurrency || 4) - 1)) },
  () => ({ w: new Worker(new URL('./worker.js', import.meta.url)), busy: 0 }));
const jobs = new Map();
let jobId = 0;
workers.forEach((wk) => {
  wk.w.onmessage = (e) => {
    wk.busy--;
    const n = jobs.get(e.data.id); jobs.delete(e.data.id);
    if (!n) return;
    if (n.resolve) { if (e.data.error) n.reject(new Error(e.data.error)); else n.resolve(e.data); return; }
    if (e.data.error) { n.state = 'error'; console.warn('nó', n.key, e.data.error); return; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(e.data.pos, 3));
    n.colors = { rgb: new THREE.BufferAttribute(e.data.color, 3, true), cls: new THREE.BufferAttribute(e.data.cls, 3, true) };
    g.setAttribute('color', n.colors[colorMode]);
    g.setAttribute('gnd', new THREE.BufferAttribute(e.data.gnd, 1));
    g.boundingSphere = n.sphere.clone();
    n.points = new THREE.Points(g, material);
    n.points.frustumCulled = false;
    n.points.visible = false;
    n.loadedCount = e.data.n;
    scene.add(n.points);
    n.state = 'loaded';
  };
});
function requestNode(n) {
  const wk = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
  if (wk.busy >= 2) return false;
  const id = ++jobId;
  jobs.set(id, n);
  wk.busy++;
  n.state = 'loading';
  wk.w.postMessage({ id, url: `${EPT}ept-data/${n.key}.laz`, origin: ORIGIN });
  return true;
}
// pedido avulso (pontos de solo para as ruas): vai para o worker menos ocupado, sem limite de fila
function decodeGround(key) {
  return new Promise((resolve, reject) => {
    const wk = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
    const id = ++jobId;
    jobs.set(id, { resolve, reject });
    wk.busy++;
    wk.w.postMessage({ id, url: `${EPT}ept-data/${key}.laz`, origin: ORIGIN, mode: 'ground' });
  });
}
function unload(n) {
  scene.remove(n.points);
  n.points.geometry.dispose();
  n.points = null; n.colors = null;
  n.state = 'idle';
}

// ---------------------------------------------------------------- escolha de nós (LOD por tamanho na tela)
const frustum = new THREE.Frustum();
const projM = new THREE.Matrix4();
let visiblePoints = 0, frame = 0;
function updateLOD() {
  frame++;
  applyCamera();
  frustum.setFromProjectionMatrix(projM.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const K = innerHeight / (2 * Math.tan((FOV * DEG) / 2));
  const minPx = 110 / quality;
  const root = nodes.get('0-0-0-0');
  const queue = [{ n: root, p: Infinity }];
  const wanted = [];
  let total = 0;
  while (queue.length) {
    // maior prioridade primeiro (lista curta: ordenação simples basta)
    let bi = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].p > queue[bi].p) bi = i;
    const { n } = queue.splice(bi, 1)[0];
    if (n.count === -1) { loadHierarchy(n.key); continue; }
    if (total + n.count > budget && wanted.length) break;
    total += n.count;
    wanted.push(n);
    for (const c of children(n)) {
      if (!frustum.intersectsSphere(c.sphere)) continue;
      const dist = Math.max(1, c.sphere.center.distanceTo(cam.pos) - c.sphere.radius);
      const px = (c.sphere.radius / dist) * K;
      if (px >= minPx) queue.push({ n: c, p: px });
    }
  }
  const want = new Set(wanted);
  for (const n of wanted) {
    n.lastUsed = frame;
    if (n.state === 'idle' && !requestNode(n)) break;
  }
  // mostra os nós pedidos que já chegaram; um nó sem o pai carregado ainda aparece (o EPT é aditivo)
  let shown = 0, loadedTotal = 0;
  const loaded = [];
  for (const n of nodes.values()) {
    if (!n.points) continue;
    n.points.visible = want.has(n);
    if (n.points.visible) shown += n.loadedCount;
    loadedTotal += n.loadedCount;
    loaded.push(n);
  }
  visiblePoints = shown;
  // libera memória: descarta os menos usados recentemente acima de 2× o orçamento
  if (loadedTotal > budget * 2) {
    loaded.filter((n) => !want.has(n)).sort((a, b) => a.lastUsed - b.lastUsed).some((n) => {
      loadedTotal -= n.loadedCount;
      unload(n);
      return loadedTotal <= budget * 1.5;
    });
  }
}

// ---------------------------------------------------------------- ruas 3D (traçado OSM + chão do LiDAR)
// Cada bloco z16 de ruas sai do modelo da engine (roads-core.js) com o relevo tirado dos pontos de solo
// (classe 2). O chão é uma grade por tile z14; o modelo de um tile usa a grade dele e das 8 vizinhas.
const GROUND_DEPTH = 5;      // nível EPT dos pontos de solo (~10 m entre pontos; ~1 MB por tile z14)
const ROAD_Z = 16, ROAD_R = 2; // blocos z16 (~560 m) em volta do foco: 5 × 5
const roadsWorker = new Worker(new URL('./roads-worker.js', import.meta.url), { type: 'module' });
const roadMat = new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
const structMat = new THREE.MeshLambertMaterial({ vertexColors: true });
const roadGroup = new THREE.Group();
scene.add(roadGroup);
let roadsOn = false, roadJobs = 0, roadId = 0;
const grounds = new Map();     // "tx/ty" z14 -> Promise (grade enviada ao worker)
const groundNodes = new Map(); // nó EPT -> Promise<pontos de solo>
const chunks = new Map();      // "x/y" z16 -> { state, group }
const roadReplies = new Map();
roadsWorker.onmessage = (e) => {
  if (e.data.type !== 'chunk') return;
  const r = roadReplies.get(e.data.id);
  roadReplies.delete(e.data.id);
  r?.(e.data);
};

// nós EPT até maxD cuja projeção horizontal cruza a caixa UTM
async function nodesInBox(box, maxD) {
  const out = [], b = info.bounds;
  const visit = async (n) => {
    if (n.count === -1) await loadHierarchy(n.key);
    const e0 = b[0] + n.x * n.w, n0 = b[1] + n.y * n.w;
    if (e0 > box.e1 || e0 + n.w < box.e0 || n0 > box.n1 || n0 + n.w < box.n0) return;
    if (n.count > 0) out.push(n.key);
    if (n.d < maxD) await Promise.all(children(n).map(visit));
  };
  await visit(nodes.get('0-0-0-0'));
  return out;
}
function ensureGround(tx, ty) {
  const key = `${tx}/${ty}`;
  let p = grounds.get(key);
  if (p) return p;
  p = (async () => {
    const box = tileBox(tx, ty);
    const keys = await nodesInBox(box, GROUND_DEPTH);
    const parts = await Promise.all(keys.map((k) => {
      let q = groundNodes.get(k);
      if (!q) { q = decodeGround(k); q.catch(() => groundNodes.delete(k)); groundNodes.set(k, q); }
      return q.catch(() => null);
    }));
    const keep = [];
    let all = 0;
    for (const r of parts) {
      if (!r) continue;
      all += r.n;
      const P = r.pts;
      for (let i = 0; i < P.length; i += 3) {
        const e = P[i] + ORIGIN[0], n = P[i + 1] + ORIGIN[1];
        if (e >= box.e0 && e <= box.e1 && n >= box.n0 && n <= box.n1) keep.push(P[i], P[i + 1], P[i + 2]);
      }
    }
    const pts = new Float32Array(keep);
    console.info(`[lidar] chão do tile z14 ${key}: ${keys.length} nós, ${pts.length / 3} pontos de solo (de ${all} lidos)`);
    roadsWorker.postMessage({ type: 'ground', key, box, pts, origin: ORIGIN }, [pts.buffer]);
  })();
  p.catch(() => grounds.delete(key));
  grounds.set(key, p);
  return p;
}
function meshGeo(a) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a.pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(a.nrm, 3));
  if (a.col) g.setAttribute('color', new THREE.BufferAttribute(a.col, 3));
  g.setIndex(new THREE.BufferAttribute(a.idx, 1));
  g.computeBoundingSphere();
  return g;
}
async function requestChunk(x, y) {
  const k = `${x}/${y}`, c = { state: 'loading', group: null };
  chunks.set(k, c);
  roadJobs++;
  try {
    const s = ROAD_Z - MZ, tx = x >> s, ty = y >> s, need = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) need.push(ensureGround(tx + dx, ty + dy));
    await Promise.all(need);
    const id = ++roadId;
    const msg = await new Promise((resolve) => {
      roadReplies.set(id, resolve);
      roadsWorker.postMessage({ type: 'chunk', id, z: ROAD_Z, x, y, origin: ORIGIN });
    });
    if (!msg.ok) throw new Error(msg.error);
    if (chunks.get(k) !== c) return; // saiu da área enquanto montava
    const g = new THREE.Group();
    if (msg.roads) g.add(new THREE.Mesh(meshGeo(msg.roads), roadMat));
    if (msg.struct) g.add(new THREE.Mesh(meshGeo(msg.struct), structMat));
    c.group = g;
    roadGroup.add(g);
    c.state = 'ready';
    if (msg.roads) {
      const p = msg.roads.pos;
      let lo = Infinity, hi = -Infinity;
      for (let i = 1; i < p.length; i += 3) { if (p[i] < lo) lo = p[i]; if (p[i] > hi) hi = p[i]; }
      console.info(`[lidar] ruas z16 ${k}: ${p.length / 3} vértices, cota ${lo.toFixed(1)}–${hi.toFixed(1)} m`);
    } else console.info(`[lidar] ruas z16 ${k}: sem vias`);
  } catch (err) {
    console.warn('[lidar] ruas', k, err);
    c.state = 'error';
  } finally {
    roadJobs--;
  }
}
function disposeChunk(c) {
  if (!c.group) return;
  roadGroup.remove(c.group);
  c.group.traverse((o) => o.geometry?.dispose());
}
function updateRoads() {
  if (!roadsOn || cam.pos.y - GROUND > 4000) return;
  const a = anchorAt(innerWidth / 2, innerHeight / 2);
  const [lng, lat] = fromUTM(a.x + ORIGIN[0], -a.z + ORIGIN[1]);
  const n = 2 ** ROAD_Z, cx = Math.floor(mercX(lng) * n), cy = Math.floor(mercY(lat) * n);
  const want = [];
  for (let dy = -ROAD_R; dy <= ROAD_R; dy++) for (let dx = -ROAD_R; dx <= ROAD_R; dx++) want.push([cx + dx, cy + dy, dx * dx + dy * dy]);
  want.sort((p, q) => p[2] - q[2]);
  for (const [x, y] of want) {
    if (roadJobs >= 2) break;
    if (!chunks.has(`${x}/${y}`)) requestChunk(x, y);
  }
  for (const [k, c] of chunks) {
    const [x, y] = k.split('/').map(Number);
    if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) > ROAD_R + 2) { disposeChunk(c); chunks.delete(k); }
  }
}

// ---------------------------------------------------------------- interface
const hud = document.getElementById('hud-stats');
const roadsBox = document.getElementById('roads-on');
roadsBox.addEventListener('change', () => {
  roadsOn = roadsBox.checked;
  roadGroup.visible = roadsOn;
  pushU.value = roadsOn ? 3 : 0;
});
if (new URLSearchParams(location.search).has('roads')) { roadsBox.checked = true; roadsOn = true; pushU.value = 3; }
document.getElementById('color-mode').addEventListener('change', (e) => {
  colorMode = e.target.value;
  for (const n of nodes.values()) if (n.points) n.points.geometry.setAttribute('color', n.colors[colorMode]);
});
document.getElementById('point-size').addEventListener('input', (e) => { material.size = +e.target.value; });
document.getElementById('quality').addEventListener('input', (e) => { quality = +e.target.value; });
document.getElementById('budget').addEventListener('change', (e) => { budget = +e.target.value * 1e6; });

function updateHud() {
  const loading = jobs.size;
  const E = cam.pos.x + ORIGIN[0], N = -cam.pos.z + ORIGIN[1];
  let ready = 0;
  for (const c of chunks.values()) if (c.state === 'ready') ready++;
  const roads = roadsOn ? `ruas ${ready}/${chunks.size}${roadJobs ? ' montando…' : ''} · ` : '';
  hud.textContent = `${(visiblePoints / 1e6).toFixed(2)} M pontos · ${loading ? `carregando ${loading}…` : 'pronto'} · ${roads}`
    + `UTM 23S ${E.toFixed(0)} E ${N.toFixed(0)} N · alt ${cam.pos.y.toFixed(0)} m`;
}

// ---------------------------------------------------------------- partida
let last = performance.now(), lodTimer = 0;
function loop(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  updateCam(dt);
  lodTimer += dt;
  if (lodTimer > 0.15) { lodTimer = 0; updateLOD(); updateRoads(); updateHud(); }
  applyCamera();
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}

(async () => {
  try {
    info = await (await fetch(EPT + 'ept.json')).json();
    nodes.set('0-0-0-0', nodeFor('0-0-0-0', -1));
    await loadHierarchy('0-0-0-0');
    requestAnimationFrame(loop);
  } catch (err) {
    hud.textContent = 'Falha ao ler o EPT da Prefeitura: ' + err.message;
  }
})();
window.__lidar = { scene, camera, roadGroup, nodes, THREE };
