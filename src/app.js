// MapsGame — motor novo.
// O MapLibre serve só para escolher o lugar (mapa 2D). A cena 3D é three.js puro, com canvas e câmera
// próprios, montada em blocos por workers (ver engine/world.js e engine/worker.js).
// O motor antigo continua acessível com ?engine=old.

import * as THREE from 'three';
import { CITIES } from './cities.js';
import { World } from './engine/world.js';
import { Walker } from './engine/walker.js';
import { atmo, makeSkyMaterial, skyLayer, fogLayer, cloudShadowLayer } from './layers/atmosphere.js';
import { toneLayer, vignetteLayer, flareLayer, motionLayer } from './layers/camera-fx.js';
import { LayerManager } from './layers/manager.js';
import { roadsLayer, riverBedLayer } from './layers/roads.js';

const $ = (id) => document.getElementById(id);
const DEG = Math.PI / 180;
const FOV = 60;
const EYE = 1.7;
const MAX_ALT = 6000;
const CAM_MIN_PITCH = -89, CAM_MAX_PITCH = 35;
const HORIZON = new THREE.Color('#dde7ef');
const ZENITH = new THREE.Color('#7aa6d6');

// interface que só faz sentido no motor antigo
$('style-toggle').classList.add('hidden');
for (const id of ['goto-pos', 'new-point']) $(id).remove();
// 📍 Coordenadas: copia um link que reabre exatamente esta vista (origem do cenário + posição/direção da câmera)
$('copy-pos').textContent = '📍 Coordenadas';
$('copy-pos').title = 'Copia um link que reabre esta mesma vista (posição, altura e direção da câmera)';
$('copy-pos').addEventListener('click', async (e) => {
  const btn = e.currentTarget; btn.blur();
  if (!sceneLL) return;
  const ll = world.toLngLat(cam.pos.x, cam.pos.z);
  const url = new URL(location.origin + location.pathname);
  url.searchParams.set('lat', sceneLL.lat.toFixed(6)); url.searchParams.set('lng', sceneLL.lng.toFixed(6));
  url.searchParams.set('cam', [cam.pos.x, cam.pos.y, cam.pos.z, cam.heading, cam.pitch].map((v) => v.toFixed(1)).join(','));
  const text = `${url} (câmera em ${ll.lat.toFixed(6)}, ${ll.lng.toFixed(6)})`;
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { /* sem permissão */ }
  if (!ok) window.prompt('Copie o link:', text);
  btn.textContent = ok ? '✅ Link copiado' : '📍 Coordenadas';
  setTimeout(() => { btn.textContent = '📍 Coordenadas'; }, 1800);
});
const walkBtn = document.createElement('button');
walkBtn.id = 'walk-btn'; walkBtn.type = 'button';
$('menu-btn').before(walkBtn);
const HINT_FLY = '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> mover · <kbd>E</kbd> sobe · <kbd>Q</kbd> desce · <kbd>Shift</kbd> devagar · Botão direito: girar · Botão do meio: arrastar · Roda: zoom · <kbd>P</kbd> pedestre';
const HINT_WALK = '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> andar · <kbd>Espaço</kbd> pula · <kbd>Shift</kbd> corre · Botão direito: girar câmera · Roda: aproximar (até 1ª pessoa) · <kbd>P</kbd> voar';

// ---------------------------------------------------------------- mapa (só para escolher o ponto)
const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [CITIES[0].lng, CITIES[0].lat],
  zoom: 15,
  pitch: 0,
  maxPitch: 0,
  attributionControl: { compact: true },
});
map.dragRotate.disable();
map.touchZoomRotate.disableRotation();
map.doubleClickZoom.disable();
map.on('styleimagemissing', (e) => {
  if (!map.hasImage(e.id)) map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
});

// ---------------------------------------------------------------- cena 3D
const canvas = document.createElement('canvas');
canvas.id = 'scene3d';
canvas.className = 'hidden';
document.body.insertBefore(canvas, $('pick-banner'));
const attrib = document.createElement('div');
attrib.id = 'attrib3d';
attrib.className = 'hidden';
attrib.innerHTML = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> · <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> · Relevo: Mapzen/AWS';
document.body.appendChild(attrib);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, reversedDepthBuffer: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
// cada luz decide quando refazer o próprio mapa (shadow.autoUpdate = false + needsUpdate)
renderer.shadowMap.autoUpdate = true;

const scene = new THREE.Scene();
scene.background = HORIZON;
scene.fog = new THREE.Fog(HORIZON, 3000, 12000);
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 30000);

// céu em degradê (desenhado primeiro, sem profundidade)
const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), makeSkyMaterial());
sky.renderOrder = -1;
sky.frustumCulled = false;
scene.add(sky);

// luz: céu + sol (intensidades × π: o three r155+ divide o Lambert por π)
const hemi = new THREE.HemisphereLight('#e9f0fa', '#8a8272', 0.62 * Math.PI);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff3df', 0.95 * Math.PI);
sun.castShadow = true;
// mapa grande e filtro mínimo: sombra de borda definida (só é refeito quando a vista muda)
const SHADOW_RES = renderer.capabilities.maxTextureSize >= 8192 ? 4096 : 2048;
sun.shadow.mapSize.set(SHADOW_RES, SHADOW_RES);
sun.shadow.bias = 0;
sun.shadow.normalBias = 0;
sun.shadow.radius = 0.8;
sun.shadow.autoUpdate = false;
scene.add(sun, sun.target);
// cascata de perto: mesma direção, intensidade 0 (o shader usa só o mapa de sombra dela)
const sunNear = new THREE.DirectionalLight('#ffffff', 0);
sunNear.castShadow = true;
sunNear.shadow.mapSize.set(SHADOW_RES, SHADOW_RES);
sunNear.shadow.bias = 0; sunNear.shadow.normalBias = 0; sunNear.shadow.radius = 0.8;
sunNear.shadow.autoUpdate = false;
scene.add(sunNear, sunNear.target);
const SUN_DIR = new THREE.Vector3();
function setSunFor(lat) {
  // sol do meio da manhã, vindo do lado do equador
  const az = (lat < 0 ? 30 : 210) * DEG, el = 52 * DEG;
  SUN_DIR.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
}
setSunFor(-23);
atmo.uSunDir.value = SUN_DIR;

const world = new World(scene, renderer);
const walker = new Walker(scene, world);
let camMode = 'fly';          // fly | walk
const ped = { dist: 10 };      // distância da câmera ao boneco (< 1 = primeira pessoa)

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- estado
// menu | picking | loading | exploring
let state = 'menu';
let currentPlace = null;
let opened = false; // já existe um cenário aberto
const cam = { pos: new THREE.Vector3(0, 300, 400), heading: 0, pitch: -35 };
let lastGround = 0;

// ---------------------------------------------------------------- câmera livre
const UP = new THREE.Vector3(0, 1, 0);
const tmpV = new THREE.Vector3();
function axes(heading, pitch) {
  const h = heading * DEG, p = pitch * DEG;
  const f = new THREE.Vector3(Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p));
  const r = new THREE.Vector3(Math.cos(h), 0, Math.sin(h));
  return { f, r, u: new THREE.Vector3().crossVectors(r, f) };
}
function applyCamera() {
  const { f } = axes(cam.heading, cam.pitch);
  camera.position.copy(cam.pos);
  camera.lookAt(tmpV.copy(cam.pos).add(f));
  camera.updateMatrixWorld();
}
function groundAt(x, z) {
  const h = world.heightAt(x, z);
  return h ?? lastGround;
}
const camHeight = () => cam.pos.y - groundAt(cam.pos.x, cam.pos.z);

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function setRay(clientX, clientY) {
  applyCamera();
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  return raycaster.ray.direction.clone();
}
// primeiro ponto do cenário (chão ou prédio) sob o cursor
function pickAt(clientX, clientY) {
  const dir = setRay(clientX, clientY);
  raycaster.far = 25000;
  const hit = raycaster.intersectObjects(world.pickables(), false)[0];
  return hit ? { p: hit.point.clone(), dist: hit.distance, dir } : null;
}
function fallbackAnchor(clientX, clientY) {
  const d = setRay(clientX, clientY), o = cam.pos, g = groundAt(o.x, o.z);
  if (d.y < -0.02) return o.clone().addScaledVector(d, Math.min((o.y - g) / -d.y, 5000));
  const dist = Math.max(80, camHeight() * 2), { f } = axes(cam.heading, 0);
  return new THREE.Vector3(o.x + f.x * dist, g, o.z + f.z * dist);
}

let camDrag = null;
const camZoom = new THREE.Vector3();
const camVel = new THREE.Vector3();
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
canvas.addEventListener('pointerdown', (e) => {
  if (state !== 'exploring' || camDrag) return;
  document.activeElement?.blur?.();
  const mode = e.button === 2 ? 'look' : e.button === 1 && camMode === 'fly' ? 'pan' : null; // como no Roblox
  if (!mode) return;
  e.preventDefault();
  let anchor = null;
  if (mode !== 'look') anchor = pickAt(e.clientX, e.clientY)?.p ?? fallbackAnchor(e.clientX, e.clientY);
  camDrag = { mode, id: e.pointerId, x: e.clientX, y: e.clientY, anchor };
  canvas.setPointerCapture?.(e.pointerId);
  document.body.dataset.cam = mode;
});
canvas.addEventListener('pointermove', (e) => {
  if (!camDrag || e.pointerId !== camDrag.id) return;
  const dx = e.clientX - camDrag.x, dy = e.clientY - camDrag.y;
  camDrag.x = e.clientX; camDrag.y = e.clientY;
  if (camDrag.mode === 'look') {
    cam.heading = (cam.heading + dx * 0.2 + 360) % 360;
    cam.pitch = Math.max(CAM_MIN_PITCH, Math.min(CAM_MAX_PITCH, cam.pitch - dy * 0.2));
  } else if (camDrag.mode === 'pan') {
    // como no Roblox Studio: desliza no plano da tela; o ponto agarrado acompanha o cursor
    const dist = Math.max(5, camDrag.anchor.distanceTo(cam.pos));
    const k = (2 * Math.tan((FOV * DEG) / 2) * dist) / canvas.clientHeight;
    const { r, u } = axes(cam.heading, cam.pitch);
    cam.pos.addScaledVector(r, -dx * k).addScaledVector(u, dy * k);
    camDrag.anchor.addScaledVector(r, -dx * k).addScaledVector(u, dy * k);
  }
});
function endCamDrag(e) {
  if (!camDrag || (e && e.pointerId !== camDrag.id)) return;
  camDrag = null;
  delete document.body.dataset.cam;
}
canvas.addEventListener('pointerup', endCamDrag);
canvas.addEventListener('pointercancel', endCamDrag);
let lastWheel = null;
canvas.addEventListener('wheel', (e) => {
  if (state !== 'exploring') return;
  e.preventDefault();
  const delta = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
  if (camMode === 'walk') { ped.dist = Math.min(60, Math.max(0.5, ped.dist * Math.exp(delta * 0.0015))); return; }
  // rolagem contínua (touchpad): reaproveita o ponto de mira por um instante
  const now = performance.now();
  let hit;
  if (lastWheel && now - lastWheel.t < 80 && Math.hypot(e.clientX - lastWheel.x, e.clientY - lastWheel.y) < 4) hit = lastWheel.hit;
  else { hit = pickAt(e.clientX, e.clientY); lastWheel = { t: now, x: e.clientX, y: e.clientY, hit }; }
  const dir = hit ? setRay(e.clientX, e.clientY) : setRay(e.clientX, e.clientY);
  const dist = hit ? hit.p.distanceTo(cam.pos) : Math.max(50, camHeight() * 3);
  let move = dist * (1 - Math.exp(delta * 0.0015));
  const pending = camZoom.dot(dir);
  if (move > 0) move = Math.min(move, Math.max(0, dist - pending - 1.5));
  else move = Math.max(move, -3000);
  camZoom.addScaledVector(dir, move);
}, { passive: false });

const keys = new Set();
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'Space',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!MOVE_KEYS.has(e.code)) return;
  keys.add(e.code);
  if (state === 'exploring') e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => { keys.clear(); endCamDrag(); });

function updateCam(dt) {
  const k = (c) => (keys.has(c) ? 1 : 0);
  const fwd = k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown');
  const side = k('KeyD') + k('ArrowRight') - k('KeyA') - k('ArrowLeft');
  if (camMode === 'walk') {
    if (spawn) trySpawnOnStreet();
    walker.update(dt, { fwd, side, run: keys.has('ShiftLeft') || keys.has('ShiftRight'), jump: keys.has('Space') }, cam.heading);
    const head = walker.pos.clone(); head.y += 1.55;
    const first = ped.dist < 1;
    walker.setVisible(!first);
    if (first) { cam.pos.copy(head); cam.pos.y += 0.1; return; }
    // terceira pessoa: atrás do boneco; aproxima se uma parede ficar no caminho
    const { f } = axes(cam.heading, cam.pitch);
    const want = head.clone().addScaledVector(f, -ped.dist);
    const t = walker.segmentBlock(head, want);
    const d = t < 1 ? Math.max(0.4, ped.dist * t - 0.3) : ped.dist;
    cam.pos.copy(head).addScaledVector(f, -d);
    const g = groundAt(cam.pos.x, cam.pos.z);
    if (cam.pos.y < g + 0.4) cam.pos.y = g + 0.4;
    return;
  }
  const up = k('KeyE') - k('KeyQ');
  const speed = Math.max(8, Math.min(400, camHeight() * 0.9)) * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 0.25 : 1);
  const { f, r } = axes(cam.heading, cam.pitch);
  const want = new THREE.Vector3().addScaledVector(f, fwd).addScaledVector(r, side).addScaledVector(UP, up).multiplyScalar(speed);
  camVel.lerp(want, 1 - Math.exp(-dt * 10));
  const zs = 1 - Math.exp(-dt * 14);
  const zoomStep = camZoom.clone().multiplyScalar(zs);
  camZoom.sub(zoomStep);
  cam.pos.addScaledVector(camVel, dt).add(zoomStep);
  const g = groundAt(cam.pos.x, cam.pos.z);
  if (cam.pos.y < g + EYE) { cam.pos.y = g + EYE; if (camVel.y < 0) camVel.y = 0; if (camZoom.y < 0) camZoom.y = 0; }
  if (cam.pos.y > g + MAX_ALT) cam.pos.y = g + MAX_ALT;
}

let spawn = null;
function trySpawnOnStreet() {
  const st = world.nearestStreet(spawn.x, spawn.z);
  if (!st) { if (performance.now() > spawn.until) spawn = null; return; }
  // olha ao longo da rua, no sentido mais parecido com o da câmera
  const diff = ((st.dir - cam.heading + 540) % 360) - 180;
  const facing = Math.abs(diff) <= 90 ? st.dir : st.dir + 180;
  walker.place(st.x, st.z, facing);
  cam.heading = ((facing % 360) + 360) % 360;
  spawn = null;
}
function setCamMode(m) {
  camMode = m;
  spawn = null;
  keys.clear(); camVel.set(0, 0, 0); camZoom.set(0, 0, 0);
  if (m === 'walk') {
    // desce na rua mais perto do ponto no centro da tela
    const r = canvas.getBoundingClientRect();
    const hit = pickAt(r.left + r.width / 2, r.top + r.height / 2);
    const x = hit ? hit.p.x : cam.pos.x, z = hit ? hit.p.z : cam.pos.z;
    walker.place(x, z, cam.heading);
    // se os blocos detalhados dali ainda não chegaram, tenta de novo enquanto carregam
    spawn = { x, z, until: performance.now() + 8000 };
    trySpawnOnStreet();
    walker.setVisible(true);
    ped.dist = 10;
    cam.pitch = -15;
  } else {
    walker.setVisible(false);
    cam.pos.y += 15; cam.pitch = Math.min(cam.pitch, -20);
  }
  walkBtn.textContent = m === 'walk' ? '🕊️ Voar (P)' : '🚶 Andar (P)';
  $('viewer-hint').innerHTML = m === 'walk' ? HINT_WALK : HINT_FLY;
}
walkBtn.textContent = '🚶 Andar (P)';
$('viewer-hint').innerHTML = HINT_FLY;
window.addEventListener('keydown', (e) => {
  if (e.code !== 'KeyP' || state !== 'exploring' || e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
  setCamMode(camMode === 'walk' ? 'fly' : 'walk');
});
walkBtn.addEventListener('click', (e) => { e.currentTarget.blur(); setCamMode(camMode === 'walk' ? 'fly' : 'walk'); });

// ---------------------------------------------------------------- sol, sombra, neblina, planos
// Sombra em duas cascatas: "sun" cobre a área grande; "sunNear" (sem luz, só sombra) cobre ~40 m em volta
// da câmera com o mesmo mapa 4096 → ~2 cm por ponto de sombra, borda reta e definida.
// Cada caixa só é refeita quando a câmera anda o bastante ou o mundo muda.
let shadowAt = null;
const shadowFit = new Map();
function fitShadow(light, B, g, force) {
  const { f } = axes(cam.heading, 0);
  const fx = cam.pos.x + f.x * B * 0.45, fz = cam.pos.z + f.z * B * 0.45;
  const fy = world.heightAt(fx, fz) ?? g;
  const prev = shadowFit.get(light);
  if (!force && prev && Math.hypot(fx - prev.x, fz - prev.z) < B * 0.05 && Math.abs(B - prev.B) < B * 0.15 && Math.abs(fy - prev.y) < Math.max(2, B * 0.03)) return;
  const texel = (2 * B) / light.shadow.mapSize.x;
  const right = new THREE.Vector3().crossVectors(UP, SUN_DIR).normalize();
  const up2 = new THREE.Vector3().crossVectors(SUN_DIR, right);
  const p = new THREE.Vector3(fx, fy, fz);
  // centro preso à grade de texels: a sombra não "ferve" quando a caixa anda
  const a = Math.round(p.dot(right) / texel) * texel, b = Math.round(p.dot(up2) / texel) * texel, c = p.dot(SUN_DIR);
  const target = right.multiplyScalar(a).addScaledVector(up2, b).addScaledVector(SUN_DIR, c);
  light.target.position.copy(target);
  const D = 700, depth = D + 2 * B;
  light.position.copy(target).addScaledVector(SUN_DIR, D);
  const sc = light.shadow.camera;
  sc.left = -B; sc.right = B; sc.top = B; sc.bottom = -B; sc.near = 1; sc.far = depth;
  sc.updateProjectionMatrix();
  light.target.updateMatrixWorld(); light.updateMatrixWorld();
  light.shadow.needsUpdate = true;
  shadowFit.set(light, { x: fx, z: fz, y: fy, B });
}
function updateSunAndView(g) {
  const hAbove = Math.max(0, cam.pos.y - g);
  const force = world.changed || !shadowAt;
  world.changed = false;
  shadowAt = true;
  fitShadow(sun, Math.min(900, Math.max(160, hAbove * 1.3 + 160)), g, force);
  fitShadow(sunNear, Math.min(160, Math.max(40, hAbove * 0.5 + 40)), g, force);
  // neblina e planos de corte acompanham a altura
  const far = Math.min(16000, 11000 + hAbove * 1.5);
  scene.fog.near = far * 0.22; scene.fog.far = far;
  const near = Math.min(30, Math.max(0.3, hAbove * 0.15));
  if (Math.abs(camera.near - near) > camera.near * 0.1 || camera.far !== far * 1.1) {
    camera.near = near; camera.far = far * 1.1; camera.updateProjectionMatrix();
  }
  sky.scale.setScalar(far * 0.9);
  sky.position.copy(cam.pos);
}

// ---------------------------------------------------------------- resolução adaptativa
const adaptRes = { max: Math.min(window.devicePixelRatio || 1, 2), min: Math.max(0.6, Math.min(window.devicePixelRatio || 1, 2) * 0.5), dts: [], t: 0, fast: 0, lastDown: 0 };
function adaptResolution(now, rawDt) {
  adaptRes.dts.push(rawDt);
  if (now - adaptRes.t < 1500) return;
  adaptRes.t = now;
  const d = adaptRes.dts.sort((a, b) => a - b), med = d[d.length >> 1] ?? 16;
  adaptRes.dts = [];
  const cur = renderer.getPixelRatio();
  let next = cur;
  if (med > 25) { next = Math.max(adaptRes.min, cur * (med > 40 ? 0.8 : 0.9)); adaptRes.fast = 0; adaptRes.lastDown = now; }
  else if (med < 18.2) { if (++adaptRes.fast >= 2 && now - adaptRes.lastDown > 4000) { next = Math.min(adaptRes.max, cur * 1.2); adaptRes.fast = 0; } }
  else adaptRes.fast = 0;
  if (Math.abs(next - cur) > 0.01) { renderer.setPixelRatio(next); resize(); }
}

// ---------------------------------------------------------------- camadas de melhoria
const layersPanel = $('layers-panel');
const layers = new LayerManager({
  THREE, scene, renderer, camera, world, walker, sky, sun, hemi, ped, keys, cam, sunDir: SUN_DIR,
  mode: () => camMode, active: () => state === 'exploring',
}, layersPanel).add(roadsLayer, riverBedLayer, skyLayer, fogLayer, cloudShadowLayer, toneLayer, vignetteLayer, flareLayer, motionLayer);
const toggleLayers = () => layersPanel.classList.toggle('hidden');
$('layers-btn').addEventListener('click', (e) => { e.currentTarget.blur(); toggleLayers(); });
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyL' && state === 'exploring' && !(e.target instanceof HTMLInputElement) && !e.ctrlKey && !e.metaKey && !e.altKey) toggleLayers();
});
$('layers-btn').textContent = '🗂️ Camadas (L)';
$('layers-btn').title = 'Liga e desliga as melhorias visuais';

// ---------------------------------------------------------------- laço
const stats = new URLSearchParams(location.search).has('stats') ? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'stats3d' })) : null;
let last = performance.now(), loadT0 = 0, frames = 0, fpsT = last, fps = 0;
renderer.setAnimationLoop(() => {
  if (state !== 'exploring' && state !== 'loading') return;
  const now = performance.now();
  const rawDt = now - last;
  const dt = Math.min(0.1, rawDt / 1000);
  last = now;
  if (state === 'exploring') { updateCam(dt); adaptResolution(now, rawDt); }
  const g = groundAt(cam.pos.x, cam.pos.z);
  if (world.heightAt(cam.pos.x, cam.pos.z) != null) lastGround = g;
  world.update(cam.pos, g);
  world.pump();
  applyCamera();
  updateSunAndView(g);
  atmo.uTime.value += dt; atmo.uFogBase.value = g; atmo.uFogFar.value = scene.fog.far;
  layers.update(dt);
  renderer.render(scene, camera);

  frames++;
  if (now - fpsT > 1000) { fps = Math.round((frames * 1000) / (now - fpsT)); frames = 0; fpsT = now; }
  if (stats) {
    const i = renderer.info.render;
    stats.textContent = `${fps} fps · ${i.calls} draws · ${(i.triangles / 1e6).toFixed(2)} M tri · px ${renderer.getPixelRatio().toFixed(2)} · blocos ${world.visible.size}/${world.chunks.size} · faltam ${world.missing}`;
  }
  if (state === 'loading') {
    const done = world.stats.built, need = done + (world.nearMissing || 0);
    setProgress(need ? done / need : 0);
    if ((world.nearMissing === 0 && done > 0) || now - loadT0 > 15000) finishLoading();
  } else {
    $('loading-more').classList.toggle('hidden', !world.missing);
    if (world.missing) $('loading-more-text').textContent = `Carregando blocos… (${world.missing})`;
  }
});

// ---------------------------------------------------------------- abrir cenário
async function openScene(ll, restore = null) {
  ll = { lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6) };
  sceneLL = ll;
  state = 'loading';
  endPicking();
  hideMenu();
  showProgress('Montando o cenário', currentPlace?.name || `${ll.lat.toFixed(4)}, ${ll.lng.toFixed(4)}`);
  canvas.classList.remove('hidden');
  attrib.classList.remove('hidden');
  $('map').style.visibility = 'hidden';
  $('viewer-ui').classList.add('hidden');
  if (camMode === 'walk') setCamMode('fly');
  world.setOrigin(ll.lng, ll.lat);
  setSunFor(ll.lat);
  shadowAt = null;
  world.stats.built = 0;
  let h0 = 0;
  try { h0 = await world.queryHeight(ll.lng, ll.lat); } catch (e) { console.warn('[relevo]', e); }
  lastGround = h0;
  atmo.uCloudY.value = h0 + 1500;
  // chegada: olhando para o ponto, um pouco afastado e de cima
  const heading = 340, pitch = -35, dist = 420;
  const { f } = axes(heading, pitch);
  cam.heading = heading; cam.pitch = pitch;
  cam.pos.set(-f.x * dist, h0 - f.y * dist, -f.z * dist);
  if (restore) { cam.pos.set(restore.x, restore.y, restore.z); cam.heading = restore.h; cam.pitch = restore.p; }
  pendingRestore = restore;
  camZoom.set(0, 0, 0); camVel.set(0, 0, 0);
  loadT0 = performance.now();
  last = loadT0;
  opened = true;
  const url = new URL(location.href);
  url.searchParams.set('lat', ll.lat.toFixed(6)); url.searchParams.set('lng', ll.lng.toFixed(6)); url.searchParams.delete('cam');
  history.replaceState(null, '', url);
}
function finishLoading() {
  hideMessage();
  state = 'exploring';
  // volta ao modo pedestre onde estava antes de recarregar
  const r = pendingRestore; pendingRestore = null;
  if (r?.mode === 'walk') {
    const h = r.h, p = r.p;
    setCamMode('walk');
    spawn = null;
    walker.place(r.wx, r.wz, r.f);
    cam.heading = h; cam.pitch = p; ped.dist = r.dist ?? 10;
  }
  $('place-name').textContent = currentPlace?.name || '';
  $('viewer-ui').classList.remove('hidden');
}

// ---------------------------------------------------------------- escolha do ponto
function startPicking(place) {
  currentPlace = place;
  state = 'picking';
  hideMenu();
  hideMessage();
  canvas.classList.add('hidden');
  attrib.classList.add('hidden');
  $('loading-more').classList.add('hidden');
  $('map').style.visibility = '';
  map.resize();
  map.jumpTo({ center: [place.lng, place.lat], zoom: 15.5 });
  document.body.classList.add('picking');
  $('pick-banner').classList.remove('hidden');
  $('viewer-ui').classList.add('hidden');
}
function endPicking() {
  document.body.classList.remove('picking');
  $('pick-banner').classList.add('hidden');
}
let pointerDown = null;
map.getCanvas().addEventListener('pointerdown', (e) => { pointerDown = [e.clientX, e.clientY]; });
map.getCanvas().addEventListener('pointerup', (e) => {
  if (state !== 'picking' || !pointerDown || e.button !== 0) return;
  const moved = Math.hypot(e.clientX - pointerDown[0], e.clientY - pointerDown[1]);
  pointerDown = null;
  if (moved > 6) return;
  const rect = map.getCanvas().getBoundingClientRect();
  const ll = map.unproject([e.clientX - rect.left, e.clientY - rect.top]);
  openScene({ lng: ll.lng, lat: ll.lat });
});


// ---------------------------------------------------------------- interface
function showMenu() {
  $('menu').classList.remove('hidden');
  $('resume-btn').classList.toggle('hidden', !opened);
}
function hideMenu() { $('menu').classList.add('hidden'); }
function showMessage(title, text) {
  $('progress').classList.add('hidden');
  $('message-title').textContent = title;
  $('message-text').textContent = text;
  $('message').classList.remove('hidden');
}
function showProgress(title, text) {
  showMessage(title, text);
  $('progress').classList.remove('hidden');
  $('progress-list').innerHTML = '';
  setProgress(0);
}
function setProgress(fr) {
  const pct = Math.round(Math.min(1, fr) * 100);
  $('progress-bar').style.width = `${pct}%`;
  $('progress-pct').textContent = `${pct}%`;
}
function hideMessage() { $('message').classList.add('hidden'); }
function resume() {
  hideMenu();
  if (opened) {
    state = 'exploring';
    $('map').style.visibility = 'hidden';
    canvas.classList.remove('hidden');
    attrib.classList.remove('hidden');
    $('viewer-ui').classList.remove('hidden');
    last = performance.now();
  }
}

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (e.code === 'Escape') {
    if (state === 'exploring') { state = 'menu'; $('viewer-ui').classList.add('hidden'); showMenu(); }
    else if (state === 'menu' && opened) resume();
    else if (state === 'picking') {
      endPicking();
      if (opened) resume(); else { state = 'menu'; showMenu(); }
    }
  }
});
$('resume-btn').addEventListener('click', resume);
$('menu-btn').addEventListener('click', () => { state = 'menu'; $('viewer-ui').classList.add('hidden'); showMenu(); });
// lista de cidades
for (const city of CITIES) {
  const btn = document.createElement('button');
  btn.innerHTML = `${city.name}<span class="country">${city.country}</span>`;
  btn.addEventListener('click', () => startPicking(city));
  $('city-list').appendChild(btn);
}

// busca (Nominatim)
$('search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('search-input').value.trim();
  const results = $('search-results');
  if (!q) return;
  results.textContent = 'Buscando…';
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`;
    const data = await (await fetch(url, { headers: { 'Accept-Language': 'pt-BR' } })).json();
    results.textContent = data.length ? '' : 'Nenhum resultado.';
    for (const item of data) {
      const btn = document.createElement('button');
      btn.textContent = item.display_name;
      btn.addEventListener('click', () => startPicking({ name: item.name || item.display_name.split(',')[0], lng: parseFloat(item.lon), lat: parseFloat(item.lat) }));
      results.appendChild(btn);
    }
  } catch (err) {
    results.textContent = 'Erro na busca: ' + err.message;
  }
});

// ---------------------------------------------------------------- posição salva (recarregar não reseta)
const POSE = 'mapsgame.pose.v1';
let sceneLL = null, pendingRestore = null;
function savePose() {
  if (state !== 'exploring' || !sceneLL) return;
  const p = { lat: sceneLL.lat, lng: sceneLL.lng, name: currentPlace?.name || '', x: cam.pos.x, y: cam.pos.y, z: cam.pos.z, h: cam.heading, p: cam.pitch, mode: camMode };
  if (camMode === 'walk') Object.assign(p, { wx: walker.pos.x, wz: walker.pos.z, f: walker.facing, dist: ped.dist });
  try { localStorage.setItem(POSE, JSON.stringify(p)); } catch { /* sem armazenamento */ }
}
function loadPose(ll) {
  try {
    const p = JSON.parse(localStorage.getItem(POSE) || 'null');
    if (p && (!ll || (Math.abs(p.lat - ll.lat) < 2e-6 && Math.abs(p.lng - ll.lng) < 2e-6)) && Number.isFinite(p.x)) return p;
  } catch { /* ignora */ }
  return null;
}
setInterval(savePose, 1000);
window.addEventListener('pagehide', savePose);
document.addEventListener('visibilitychange', () => { if (document.hidden) savePose(); });

// links diretos: ?city=Paris (escolher ponto) · ?lat=-23.56&lng=-46.65 (abre o cenário direto)
const params = new URLSearchParams(location.search);
const cityParam = params.get('city');
const found = cityParam && CITIES.find((c) => c.name.toLowerCase() === cityParam.toLowerCase());
if (params.has('lat') && params.has('lng')) {
  const ll = { lat: +parseFloat(params.get('lat')).toFixed(6), lng: +parseFloat(params.get('lng')).toFixed(6) };
  let saved = loadPose(ll);
  // ?cam=x,y,z,rumo,inclinação (do botão 📍 Coordenadas) vale mais que a última vista salva
  const cp = (params.get('cam') || '').split(',').map(Number);
  if (cp.length === 5 && cp.every(Number.isFinite)) saved = { name: saved?.name || '', x: cp[0], y: cp[1], z: cp[2], h: cp[3], p: cp[4], mode: 'fly' };
  currentPlace = found || { name: saved?.name || '' };
  openScene(ll, saved);
} else if (found) {
  startPicking(found);
} else {
  const saved = loadPose(null);
  if (saved) { currentPlace = { name: saved.name }; openScene({ lat: saved.lat, lng: saved.lng }, saved); }
  else { currentPlace = CITIES[0]; openScene({ lng: CITIES[0].lng, lat: CITIES[0].lat }); }
}

// depuração no console
window.viewer = { layers, atmo,
  map, world, renderer, scene, camera, cam, walker, setCamMode, openScene, startPicking, adaptRes,
  get state() { return state; },
  get fps() { return fps; },
};
