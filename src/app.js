// MapsGame.
// O MapLibre serve só para escolher o lugar (mapa 2D). A cena 3D é three.js puro, com canvas e câmera
// próprios, montada em blocos por workers (ver engine/world.js e engine/worker.js).

import * as THREE from 'three';
import { CITIES } from './cities.js';
import { World } from './engine/world.js';
import { atmo, atmoOpts, makeSkyMaterial, skyLayer, fogLayer, cloudShadowLayer, reflectLayer, windowsLayer } from './layers/atmosphere.js';
import { rainFx } from './layers/rain.js'; // chuva fora da lista de camadas por ora: só dia de sol
import { toneLayer, vignetteLayer, flareLayer } from './layers/camera-fx.js';
import { LayerManager } from './layers/manager.js';
import { roadsLayer, sidewalkLayer, roadMapLayer, trafficDebugLayer, roadTypeLayers, riverBedLayer, airportLayer, vegLayer, satGroundLayer } from './layers/roads.js';
import { heightsLayer, overtureLayer } from './layers/buildings.js';
import { parkedLayer } from './life/parked.js';
import { lightingLayer, powerLayer } from './layers/lighting.js';
import { lifeLayers, soundLayer, soundHorn, soundUnlock, soundState, soundCabin, soundRpm, rpmSilent, vehicleMirror, trafficFrame, trafficTakePick, trafficSelectedPose, trafficSelected, trafficDebugHide, trafficFollow, trafficWaiting, trafficRoute, startTrip, cancelTrip, trafficDrivePick, trafficTakeDrivePick, trafficDrive, setTraffic, trafficParams, VEH_LAYER, PARK_LAYER } from './life/life.js';
import { Cockpit, cockpitSeat } from './life/cockpit.js';
import { initMinimap } from './minimap.js';
import { initGps } from './gps.js';
import { fetchRoutes, searchPlaces, reversePlace } from './life/trip.js';
import { initTrafficPanel } from './life/traffic-panel.js';
import { archiLayer, initArchiPanel } from './layers/archi-panel.js';
import { tag, initInspector } from './debug/inspect.js';

const $ = (id) => document.getElementById(id);
const DEG = Math.PI / 180;
const FOV = 60;
const EYE = 1.7;
const MAX_ALT = 6000;
const CAM_MIN_PITCH = -89, CAM_MAX_PITCH = 35;
const HORIZON = new THREE.Color('#dde7ef');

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
// zoom e "minha localização" (ponto azul) no canto, como num aplicativo de mapas
let myLL = null;
const geo = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true, timeout: 10000 }, fitBoundsOptions: { maxZoom: 15.5, duration: 0 } });
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
map.addControl(geo, 'bottom-right');
geo.on('geolocate', (e) => { myLL = { lng: e.coords.longitude, lat: e.coords.latitude }; });
geo.on('error', (e) => console.warn('[localização]', e.message || e));
// centra o mapa na localização atual (o controle só aceita o pedido depois de checar a permissão: insiste um pouco)
function locateMe(tries = 25) { if (!geo.trigger() && tries > 0) setTimeout(() => locateMe(tries - 1), 200); }
map.on('styleimagemissing', (e) => {
  if (!map.hasImage(e.id)) map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
});

// ---------------------------------------------------------------- cena 3D
const canvas = document.createElement('canvas');
canvas.id = 'scene3d';
canvas.className = 'hidden';
document.body.insertBefore(canvas, $('trip-panel'));
const attrib = document.createElement('div');
attrib.id = 'attrib3d';
attrib.className = 'hidden';
attrib.innerHTML = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> · <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> · Relevo: Mapzen/AWS · Imagens: Esri, Maxar, Earthstar Geographics';
document.body.appendChild(attrib);

// Qualidade leve (camada "Qualidade leve", em Desempenho): sem suavização de bordas (MSAA), no
// máximo 1 pixel por pixel da tela (pode descer até 0,5), sombras 1024² e gramado só com as manchas grandes.
// O MSAA só se escolhe ao criar o contexto WebGL, então trocar o preset recarrega a página (a vista volta igual).
const LITE = (() => {
  try { return JSON.parse(localStorage.getItem('mapsgame.layers.v1') || '{}').lite === true; } catch { return false; }
})();
atmoOpts.lite = LITE;
const DPR = Math.min(window.devicePixelRatio || 1, LITE ? 1 : 2);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !LITE, reversedDepthBuffer: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(DPR);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
// cada luz decide quando refazer o próprio mapa (shadow.autoUpdate = false + needsUpdate)
renderer.shadowMap.autoUpdate = true;

const scene = new THREE.Scene();
scene.background = HORIZON;
scene.fog = new THREE.Fog(HORIZON, 3000, 12000);
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 30000);

// céu: desenhado POR ÚLTIMO entre os opacos, com teste de profundidade — o shader dele (cirros + nuvens, dezenas
// de ruídos por pixel) só roda onde o céu aparece, não embaixo de prédio e chão. A esfera fica entre a neblina
// cheia (fog.far) e o plano de corte (camera.far = 1,1×), então tapa só o que já é 100% neblina.
const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), makeSkyMaterial());
sky.renderOrder = 1e6;
sky.material.depthTest = true;
sky.frustumCulled = false;
tag(sky, 'sky');
scene.add(sky);

// luz: céu + sol (intensidades × π: o three r155+ divide o Lambert por π)
const hemi = new THREE.HemisphereLight('#e9f0fa', '#8a8272', 0.62 * Math.PI);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff3df', 0.95 * Math.PI);
sun.castShadow = true;
// mapa 2048² e filtro mínimo (só é refeito quando a vista muda). Era 4096²: 4× os pixels a preencher a cada
// refeita e 64 MB por cascata; com a cascata de perto (~80 m de lado na rua) 2048 ainda dá ~4 cm por texel.
// ?shadow=4096 volta à definição alta.
const SHADOW_RES = Math.min(renderer.capabilities.maxTextureSize, Number(new URLSearchParams(location.search).get('shadow')) || (LITE ? 1024 : 2048));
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
// SOMBRA DOS VEÍCULOS: as duas cascatas acima só são refeitas quando a vista muda, então quem anda não pode entrar
// nelas. Terceira luz (intensidade 0, mesma caixa da cascata de perto) com um mapa só dos veículos (camada VEH_LAYER),
// refeito todo quadro — barato, só eles são desenhados. O shader (atmosphere.js, aSunShadow) junta os três mapas.
// O three usa as camadas da câmera principal quando a da sombra só tem a camada 0: as cascatas fixas ligam a
// camada 1 (vazia) para usarem as próprias camadas e deixarem os veículos de fora.
camera.layers.enable(VEH_LAYER);
sun.shadow.camera.layers.enable(1); sunNear.shadow.camera.layers.enable(1);
const sunVeh = new THREE.DirectionalLight('#ffffff', 0);
sunVeh.castShadow = true;
sunVeh.shadow.mapSize.set(SHADOW_RES, SHADOW_RES);
sunVeh.shadow.bias = 0; sunVeh.shadow.normalBias = 0.02; sunVeh.shadow.radius = 0.8;
sunVeh.shadow.camera.layers.set(VEH_LAYER); sunVeh.shadow.camera.layers.enable(PARK_LAYER);   // + as caixas de sombra dos estacionados (parked.js, proxyGeo)
scene.add(sunVeh, sunVeh.target);
// Hora do dia: o sol segue a hora solar local, a latitude do cenário e a época do ano (declinação de hoje).
// SUN_DIR = onde o sol está de verdade (céu físico); LIGHT_DIR = de onde vem a luz direta e a sombra
// (o sol; à noite não há luz direta, só a direção da sombra muda no crepúsculo, quando ela já não aparece).
const SUN_DIR = new THREE.Vector3(), LIGHT_DIR = new THREE.Vector3();
const DECL = (() => {
  const d = new Date(), n = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5);
  return -23.44 * DEG * Math.cos((2 * Math.PI * (n + 10)) / 365);
})();
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const TIME_STORE = 'mapsgame.time.v1';
let sceneLat = -23, timeH = 10, timePlay = false;
try { const t = parseFloat(localStorage.getItem(TIME_STORE)); if (t >= 0 && t < 24) timeH = t; } catch { /* sem armazenamento */ }
{ const t = parseFloat(new URLSearchParams(location.search).get('t')); if (t >= 0 && t < 24) timeH = t; } // link com a hora
const sunDirty = new Set(); // luzes cuja sombra ainda não acompanhou o sol
function updateSun() {
  const phi = sceneLat * DEG, H = (timeH - 12) * 15 * DEG;
  const sd = Math.sin(DECL), cd = Math.cos(DECL), sp = Math.sin(phi), cp = Math.cos(phi);
  // leste, cima, norte → mundo (+x = leste, −z = norte)
  SUN_DIR.set(-cd * Math.sin(H), sp * sd + cp * cd * Math.cos(H), -(cp * sd - sp * cd * Math.cos(H))).normalize();
  if (SUN_DIR.y > -0.07) LIGHT_DIR.copy(SUN_DIR);
  else LIGHT_DIR.set(-SUN_DIR.x, 0.2 - 0.8 * SUN_DIR.y, -SUN_DIR.z).normalize();
  atmo.uNight.value = sstep(-0.07, -0.21, SUN_DIR.y);
  atmo.uLamp.value = sstep(0.02, -0.1, SUN_DIR.y); // janelas só aparecem do pôr do sol em diante
  sunDirty.add(sun).add(sunNear); // as sombras seguem o sol no ritmo de updateSunAndView
}
atmo.uSunDir.value = LIGHT_DIR;

const world = new World(scene, renderer);

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- estado
// menu | picking | loading | exploring
let state = 'picking';
let currentPlace = null;
let opened = false; // já existe um cenário aberto
const cam = { pos: new THREE.Vector3(0, 300, 400), heading: 0, pitch: -35 };
let lastGround = 0;

// ---------------------------------------------------------------- câmera livre
const UP = new THREE.Vector3(0, 1, 0);
const tmpV = new THREE.Vector3();
// `out` reaproveitado (AX1/AX2) nos caminhos de todo quadro: sem Vector3 novo por quadro para o GC
const newAxes = () => ({ f: new THREE.Vector3(), r: new THREE.Vector3(), u: new THREE.Vector3() });
const AX1 = newAxes(), AX2 = newAxes();
function axes(heading, pitch, out = newAxes()) {
  const h = heading * DEG, p = pitch * DEG;
  out.f.set(Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p));
  out.r.set(Math.cos(h), 0, Math.sin(h));
  out.u.crossVectors(out.r, out.f);
  return out;
}
function applyCamera() {
  const { f } = axes(cam.heading, cam.pitch, AX1);
  camera.position.copy(cam.pos);
  if (cam.q) camera.quaternion.copy(cam.q);   // dentro do carro: a cabeça do motorista, com o tombo (rolagem) que o lookAt não tem
  else camera.lookAt(tmpV.copy(cam.pos).add(f));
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
const camWant = new THREE.Vector3(), camZoomStep = new THREE.Vector3(); // rascunho do updateCam (sem alocar por quadro)
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
canvas.addEventListener('pointerdown', (e) => {
  if (state !== 'exploring' || camDrag) return;
  document.activeElement?.blur?.();
  // como no Roblox; Ctrl + botão esquerdo também arrasta (para quem não tem botão do meio)
  const mode = e.button === 2 ? 'look' : e.button === 1 || (e.button === 0 && e.ctrlKey) ? 'pan' : null;
  if (!mode) return;
  e.preventDefault();
  let anchor = null;
  if (mode !== 'look') anchor = pickAt(e.clientX, e.clientY)?.p ?? fallbackAnchor(e.clientX, e.clientY);
  sceneCtxHide();
  camDrag = { mode, id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now(), anchor };
  canvas.setPointerCapture?.(e.pointerId);
  document.body.dataset.cam = mode;
});
canvas.addEventListener('pointermove', (e) => {
  if (!camDrag || e.pointerId !== camDrag.id) return;
  const dx = e.clientX - camDrag.x, dy = e.clientY - camDrag.y;
  camDrag.x = e.clientX; camDrag.y = e.clientY;
  if (camDrag.mode === 'look') {
    const sens = 0.2 * camera.fov / FOV;   // com zoom (câmera de dentro), o olhar gira mais devagar
    cam.heading = (cam.heading + dx * sens + 360) % 360;
    cam.pitch = Math.max(CAM_MIN_PITCH, Math.min(CAM_MAX_PITCH, cam.pitch - dy * sens));
  } else if (camDrag.mode === 'pan') {
    // como no Roblox Studio: desliza no plano da tela; o ponto agarrado acompanha o cursor
    const dist = Math.max(5, camDrag.anchor.distanceTo(cam.pos));
    const k = (2 * Math.tan((camera.fov * DEG) / 2) * dist) / canvas.clientHeight;
    const { r, u } = axes(cam.heading, cam.pitch);
    cam.pos.addScaledVector(r, -dx * k).addScaledVector(u, dy * k);
    camDrag.anchor.addScaledVector(r, -dx * k).addScaledVector(u, dy * k);
  }
});
function endCamDrag(e) {
  if (!camDrag || (e && e.pointerId !== camDrag.id)) return;
  const d = camDrag; camDrag = null;
  // botão direito sem arrastar (clique, não giro): menu do ponto
  if (e?.type === 'pointerup' && d.mode === 'look' && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 5 && performance.now() - d.t0 < 600 && !trafficDrivePick(e.clientX, e.clientY)) sceneCtxShow(e.clientX, e.clientY);   // com trânsito: num veículo, dirigir (a resposta chega em updateDrive); fora dele, o menu
  delete document.body.dataset.cam;
}
canvas.addEventListener('pointerup', endCamDrag);
canvas.addEventListener('pointercancel', endCamDrag);
// MENU DO BOTÃO DIREITO: as coordenadas do ponto clicado (como no Google Maps) e o link que reabre esta vista
const sceneCtx = $('scene-ctx'), ctxLL = sceneCtx.querySelector('[data-w=ll]');
let ctxPoint = null;
function sceneCtxShow(x, y) {
  const p = pickAt(x, y)?.p ?? fallbackAnchor(x, y), ll = world.toLngLat(p.x, p.z);
  ctxPoint = `${ll.lat.toFixed(6)}, ${ll.lng.toFixed(6)}`;
  ctxLL.textContent = `📍 Copiar coordenadas (${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)})`;
  sceneCtx.classList.remove('hidden');
  sceneCtx.style.left = Math.min(x, innerWidth - sceneCtx.offsetWidth - 8) + 'px'; sceneCtx.style.top = Math.min(y, innerHeight - sceneCtx.offsetHeight - 8) + 'px';
}
function sceneCtxHide() { sceneCtx.classList.add('hidden'); }
function viewLink() {
  const url = new URL(location.origin + location.pathname);
  url.searchParams.set('lat', sceneLL.lat.toFixed(6)); url.searchParams.set('lng', sceneLL.lng.toFixed(6));
  url.searchParams.set('cam', [cam.pos.x, cam.pos.y, cam.pos.z, cam.heading, cam.pitch].map((v) => v.toFixed(1)).join(','));
  url.searchParams.set('t', timeH.toFixed(2));
  return url.toString();
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { window.prompt('Copie:', text); return false; }
}
sceneCtx.addEventListener('mousedown', (e) => e.preventDefault());
sceneCtx.addEventListener('contextmenu', (e) => e.preventDefault());
sceneCtx.addEventListener('click', async (e) => {
  const w = e.target.closest('button')?.dataset.w; if (!w) return;
  sceneCtxHide();
  if (w === 'll') copyText(ctxPoint);
  else if (w === 'link' && sceneLL) copyText(viewLink());
});
window.addEventListener('pointerdown', (e) => { if (!sceneCtx.contains(e.target) && e.target !== canvas) sceneCtxHide(); });
canvas.addEventListener('wheel', sceneCtxHide, { passive: true });
let lastWheel = null;
canvas.addEventListener('wheel', (e) => {
  if (state !== 'exploring') return;
  e.preventDefault();
  const delta = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
  if (vcam?.mode === 'ride') { setRideFov(rideFov * Math.exp(delta * 0.0008)); return; }   // dentro: a roda abre / fecha o campo de visão
  // rolagem contínua (touchpad): reaproveita o ponto de mira por um instante
  const now = performance.now();
  let hit;
  if (lastWheel && now - lastWheel.t < 80 && Math.hypot(e.clientX - lastWheel.x, e.clientY - lastWheel.y) < 4) hit = lastWheel.hit;
  else { hit = pickAt(e.clientX, e.clientY); lastWheel = { t: now, x: e.clientX, y: e.clientY, hit }; }
  const dir = setRay(e.clientX, e.clientY);
  const dist = hit ? hit.p.distanceTo(cam.pos) : Math.max(50, camHeight() * 3);
  let move = dist * (1 - Math.exp(delta * 0.0015));
  const pending = camZoom.dot(dir);
  if (move > 0) move = Math.min(move, Math.max(0, dist - pending - 1.5));
  else move = Math.max(move, -3000);
  camZoom.addScaledVector(dir, move);
}, { passive: false });

const keys = new Set();
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight']);
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.metaKey || e.altKey) return;
  if (!MOVE_KEYS.has(e.code) && !(drive && e.code === 'Space')) return;   // Espaço: freio de mão do modo livre
  // com Ctrl só valem as setas (giram a visão); outros atalhos Ctrl+tecla ficam livres
  if (e.ctrlKey && !e.code.startsWith('Arrow') && !e.code.startsWith('Control')) return;
  keys.add(e.code);
  if (state === 'exploring') e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => { keys.clear(); endCamDrag(); });

let arrowAgl = null; // altura sobre o chão travada enquanto as setas andam
function updateCam(dt) {
  const k = (c) => (keys.has(c) ? 1 : 0);
  const fwd = k('KeyW') - k('KeyS');
  const turn = k('ArrowRight') - k('ArrowLeft'); // ←/→ giram a visão no lugar (rumo), não andam de lado
  const up = k('KeyE') - k('KeyQ');
  // A/D e ↑/↓: andam pelo mapa no plano horizontal (altura mantida), seguindo o rumo da câmera;
  // com Ctrl, ↑/↓ giram o pitch
  const ax = k('KeyD') - k('KeyA'), ay = k('ArrowUp') - k('ArrowDown');
  const ctrl = keys.has('ControlLeft') || keys.has('ControlRight');
  const rate = 90 * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 2 : 1) * dt;
  if (ctrl && ay) cam.pitch = Math.max(CAM_MIN_PITCH, Math.min(CAM_MAX_PITCH, cam.pitch + ay * rate));
  if (turn) cam.heading = (cam.heading + turn * rate + 360) % 360;
  const flatFwd = ctrl ? 0 : ay, flatSide = ctrl ? 0 : ax;
  const speed = Math.max(8, Math.min(400, camHeight() * 0.9)) * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 3 : 1);
  const { f } = axes(cam.heading, cam.pitch, AX1);
  const { f: hf, r: hr } = axes(cam.heading, 0, AX2);
  const want = camWant.set(0, 0, 0).addScaledVector(f, fwd).addScaledVector(UP, up)
    .addScaledVector(hf, flatFwd).addScaledVector(hr, flatSide).multiplyScalar(speed);
  camVel.lerp(want, 1 - Math.exp(-dt * 10));
  const zs = 1 - Math.exp(-dt * 14);
  const zoomStep = camZoomStep.copy(camZoom).multiplyScalar(zs);
  camZoom.sub(zoomStep);
  // A/D e ↑/↓ mantêm a altura em relação ao chão (segue o relevo), inclusive no deslize ao soltar;
  // qualquer outro comando (W/S, Q/E, zoom, arrasto) devolve o controle livre da altura
  const arrows = flatFwd || flatSide;
  const other = fwd || up || camDrag || camZoom.lengthSq() > 0.01;
  if (other) arrowAgl = null;
  else if (arrows && arrowAgl === null) arrowAgl = camHeight();
  else if (!arrows && arrowAgl !== null && Math.hypot(camVel.x, camVel.z) < 0.05) arrowAgl = null;
  cam.pos.addScaledVector(camVel, dt).add(zoomStep);
  if (arrowAgl !== null) { cam.pos.y = groundAt(cam.pos.x, cam.pos.z) + arrowAgl; camVel.y = 0; }
  const g = groundAt(cam.pos.x, cam.pos.z);
  if (cam.pos.y < g + EYE) { cam.pos.y = g + EYE; if (camVel.y < 0) camVel.y = 0; if (camZoom.y < 0) camZoom.y = 0; }
  if (cam.pos.y > g + MAX_ALT) cam.pos.y = g + MAX_ALT;
}


// ---------------------------------------------------------------- sol, sombra, neblina, planos
// Sombra em duas cascatas: "sun" cobre a área grande; "sunNear" (sem luz, só sombra) cobre ~40 m em volta
// da câmera com o mesmo mapa 4096 → ~2 cm por ponto de sombra, borda reta e definida.
// Cada caixa só é refeita quando a câmera anda o bastante ou o mundo muda.
let shadowAt = null;
const shadowFit = new Map();
const shRight = new THREE.Vector3(), shUp = new THREE.Vector3(), shP = new THREE.Vector3();
// busy: a outra cascata já foi refeita neste quadro — esta espera o próximo (a não ser na primeira vez)
function fitShadow(light, B, g, force, busy) {
  const { f } = axes(cam.heading, 0, AX2);
  const fx = cam.pos.x + f.x * B * 0.45, fz = cam.pos.z + f.z * B * 0.45;
  const fy = world.heightAt(fx, fz) ?? g;
  const prev = shadowFit.get(light);
  // anda 12% do lado da caixa antes de refazer (a caixa vai 45% à frente da câmera: ainda sobra chão coberto adiante)
  if (!force && prev && Math.hypot(fx - prev.x, fz - prev.z) < B * 0.12 && Math.abs(B - prev.B) < B * 0.15 && Math.abs(fy - prev.y) < Math.max(2, B * 0.03)) return false;
  if (busy && prev) return false;
  const texel = (2 * B) / light.shadow.mapSize.x;
  // a sombra acompanha a luz direta (sol ou lua)
  const right = shRight.crossVectors(UP, LIGHT_DIR);
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0); else right.normalize(); // luz a pino
  const up2 = shUp.crossVectors(LIGHT_DIR, right);
  const p = shP.set(fx, fy, fz);
  // centro preso à grade de texels: a sombra não "ferve" quando a caixa anda
  const a = Math.round(p.dot(right) / texel) * texel, b = Math.round(p.dot(up2) / texel) * texel, c = p.dot(LIGHT_DIR);
  const target = right.multiplyScalar(a).addScaledVector(up2, b).addScaledVector(LIGHT_DIR, c);
  light.target.position.copy(target);
  const D = 700, depth = D + 2 * B;
  light.position.copy(target).addScaledVector(LIGHT_DIR, D);
  const sc = light.shadow.camera;
  sc.left = -B; sc.right = B; sc.top = B; sc.bottom = -B; sc.near = 1; sc.far = depth;
  sc.updateProjectionMatrix();
  light.target.updateMatrixWorld(); light.updateMatrixWorld();
  light.shadow.needsUpdate = true;
  shadowFit.set(light, { x: fx, z: fz, y: fy, B });
  shadowPend.delete(light);
  return true;
}
// cascatas que ficaram devendo uma refeita (bloco chegou, sol andou): uma por quadro, nunca as duas juntas — refazer
// as duas no mesmo quadro (milhões de triângulos cada) dava o pico que engasgava o movimento
const shadowPend = new Set();
let shadowForceT = 0;
const shadowSunT = new Map();
function updateSunAndView(g) {
  const hAbove = Math.max(0, cam.pos.y - g);
  // bloco chegando/trocando refaz as duas cascatas inteiras (4096²): no máximo 4×/s, o resto espera a próxima
  const now = performance.now();
  // carregando: a leva de blocos troca o tempo todo, então espera 1 s entre refeitas (a sombra fica um instante
  // atrasada nas bordas); assentou, volta aos 250 ms
  const force = !shadowAt || (world.changed && now - shadowForceT > (world.loading ? 1000 : 250));
  if (force) { world.changed = false; shadowForceT = now; sunDirty.clear(); shadowPend.add(sunNear).add(sun); }
  shadowAt = true;
  // sol andando (hora correndo: 6°/s): a cascata perto segue a cada 100 ms e a longe a cada 250 ms, nunca as duas
  // no mesmo quadro — refazer as duas (4096²) todo quadro derrubava o FPS
  if (sunDirty.size) {
    if (sunDirty.has(sunNear) && now - (shadowSunT.get(sunNear) ?? 0) > 100) { sunDirty.delete(sunNear); shadowSunT.set(sunNear, now); shadowPend.add(sunNear); }
    else if (sunDirty.has(sun) && now - (shadowSunT.get(sun) ?? 0) > 250) { sunDirty.delete(sun); shadowSunT.set(sun, now); shadowPend.add(sun); }
  }
  // a de perto primeiro (é a que se vê); a de longe, se a de perto não precisou neste quadro
  const did = fitShadow(sunNear, Math.min(160, Math.max(40, hAbove * 0.5 + 40)), g, shadowPend.has(sunNear), false);
  fitShadow(sun, Math.min(900, Math.max(160, hAbove * 1.3 + 160)), g, shadowPend.has(sun), did);
  if (sunVeh.castShadow) {   // a dos veículos segue a caixa da cascata de perto (todo quadro: é só copiar)
    const a = sunNear.shadow.camera, b = sunVeh.shadow.camera;
    b.left = a.left; b.right = a.right; b.top = a.top; b.bottom = a.bottom; b.near = a.near; b.far = a.far; b.updateProjectionMatrix();
    sunVeh.position.copy(sunNear.position); sunVeh.target.position.copy(sunNear.target.position);
    sunVeh.target.updateMatrixWorld(); sunVeh.updateMatrixWorld();
  }
  // neblina e planos de corte acompanham a altura
  const far = Math.min(16000, 11000 + hAbove * 1.5);
  scene.fog.near = far * 0.22; scene.fog.far = far;
  const near = Math.min(30, Math.max(0.3, hAbove * 0.15));
  if (Math.abs(camera.near - near) > camera.near * 0.1 || camera.far !== far * 1.1) {
    camera.near = near; camera.far = far * 1.1; camera.updateProjectionMatrix();
  }
  sky.scale.setScalar(far * 1.06); // faces da esfera (24 anéis) chegam a 0,991× o raio: ainda além de fog.far
  sky.position.copy(cam.pos);
}

// ---------------------------------------------------------------- resolução adaptativa
const adaptRes = { max: DPR, min: LITE ? 0.5 : Math.max(0.6, DPR * 0.5), dts: [], t: 0, fast: 0, lastDown: 0 };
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
// ---------------------------------------------------------------- hora do dia
const timeRange = $('time-range'), timeLabel = $('time-label'), timePlayBtn = $('time-play');
function showTime() {
  const m = Math.round(timeH * 60) % 1440;
  timeLabel.textContent = `${atmo.uRain.value > 0.2 ? '🌧️' : SUN_DIR.y > 0 ? '☀️' : SUN_DIR.y > -0.21 ? '🌆' : '🌙'} ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  if (document.activeElement !== timeRange) timeRange.value = timeH;
}
function setTime(h, save = true) {
  timeH = ((h % 24) + 24) % 24;
  updateSun(); showTime();
  if (save) { try { localStorage.setItem(TIME_STORE, timeH.toFixed(2)); } catch { /* sem armazenamento */ } }
}
function setTimePlay(on) {
  timePlay = on;
  timePlayBtn.textContent = on ? '⏸' : '▶';
  if (!on) setTime(timeH);
}
// ---------------------------------------------------------------- tempo (nuvens)
// Cada cenário sorteia um "clima": direção e força do vento e uma série lenta de quantidade de nuvens, que muda
// ao longo do dia (e de um dia para o outro quando o tempo passa sozinho), com cúmulos crescendo à tarde.
// As nuvens andam com o vento no tempo real e também com a hora do dia (arrastar a hora = time-lapse).
// ?clouds=0..1 fixa a quantidade.
const wx = { seed: 0, dir: 0, speed: 10, day: 0, realT: 0, fixed: 0.2 }; // dia de sol: poucas nuvens fixas (?clouds=0..1 muda)
{ const c = parseFloat(new URLSearchParams(location.search).get('clouds')); if (c >= 0 && c <= 1) wx.fixed = c; }
function rollWeather() {
  wx.seed = Math.random() * 1000; wx.dir = Math.random() * 2 * Math.PI; wx.speed = 4 + Math.random() * 12; wx.day = 0;
}
const wxHash = (n) => { const s = Math.sin(n * 127.1 + wx.seed * 311.7) * 43758.5453; return s - Math.floor(s); };
function cloudCover(T) { // T = horas desde o começo do cenário
  const k = T / 7, i = Math.floor(k), t = k - i, s = t * t * (3 - 2 * t);
  const n = wxHash(i) * (1 - s) + wxHash(i + 1) * s;                 // muda devagar, a cada ~7 h
  const base = 0.04 + 0.78 * Math.pow(n, 1.4);                        // limpo a encoberto, mais vezes parcial
  const h = ((T % 24) + 24) % 24;
  const conv = 0.2 * Math.exp(-(((h - 15) / 3.2) ** 2)) * (1 - base); // cúmulos de tarde
  return Math.min(0.86, base + conv);
}
function updateClouds(dt) {
  wx.realT += dt;
  const T = wx.day * 24 + timeH;
  const cover = (atmo.uCloudCover.value = cloudsOn ? wx.fixed ?? cloudCover(T) : 0);
  // céu fechado a partir de ~55% de nuvens; chove quando passa de ~66% (nuvem grossa e contínua)
  atmo.uOvercast.value = sstep(0.55, 0.82, cover);
  atmo.uRain.value = rainFx.on ? sstep(0.66, 0.82, cover) : 0;
  atmo.uWind.value.set(Math.cos(wx.dir) * wx.speed, Math.sin(wx.dir) * wx.speed);
  const d = wx.speed * (wx.realT + T * 600); // 1 h no relógio = 10 min de vento
  atmo.uCloudOff.value.set(Math.cos(wx.dir) * d, Math.sin(wx.dir) * d);
  atmo.uCloudEvo.value = wx.realT * 0.002 + T * 0.12;
}
rollWeather();
// camada "Nuvens" (desligada por enquanto): sem ela o céu fica limpo, sem cirros, sem sombra de nuvem e sem chuva,
// e os shaders pulam todo o ruído das nuvens (cada pixel do céu fazia ~15 oitavas de ruído)
let cloudsOn = false;
const cloudsLayer = {
  id: 'clouds', group: 'Céu e ar', name: 'Nuvens', default: false,
  desc: 'nuvens e cirros no céu, que mudam com o clima do dia; o céu fechado traz a chuva. Desligada, o céu fica limpo e a GPU não calcula nada das nuvens',
  enable: () => { cloudsOn = true; },
  disable: () => { cloudsOn = false; },
};
timeRange.addEventListener('input', () => setTime(parseFloat(timeRange.value)));
timeRange.addEventListener('change', () => timeRange.blur()); // devolve o teclado para a câmera
timePlayBtn.addEventListener('click', (e) => { e.currentTarget.blur(); setTimePlay(!timePlay); });
setTime(timeH, false);

const layersPanel = $('layers-panel');
// ---------------------------------------------------------------- sombras (camadas)
// Desligar tira a passada de sombra inteira (e solta os mapas 4096² da memória). Ligar/desligar recompila os
// materiais uma vez (o three monta o shader com ou sem sombra): um engasgo curto na troca, nada depois.
const shadowOpt = { on: true, near: true };
function applyShadows() {
  const on = shadowOpt.on, near = on && shadowOpt.near;
  renderer.shadowMap.enabled = on;
  sun.castShadow = on; sunNear.castShadow = near; sunVeh.castShadow = near;   // a dos veículos vai junto com a de perto: o shader conta os mapas pela ordem (sol, perto, veículos)
  for (const l of [sun, sunNear, sunVeh]) if (!l.castShadow && l.shadow.map) { l.shadow.map.dispose(); l.shadow.map = null; }
  shadowAt = null; // ao religar, as caixas e os mapas são refeitos na hora
}
const shadowLayer = {
  id: 'sunShadow', group: 'Céu e ar', name: 'Sombras do sol', default: true,
  desc: 'sombra de prédios, árvores, postes e relevo projetada pelo sol (ou pela lua). Desligada, a GPU deixa de redesenhar a cena para os mapas de sombra: bom ganho de FPS em máquina fraca',
  enable: () => { shadowOpt.on = true; applyShadows(); },
  disable: () => { shadowOpt.on = false; applyShadows(); },
};
const liteLayer = {
  id: 'lite', group: 'Desempenho', name: 'Qualidade leve', default: false,
  desc: 'para placas de vídeo mais fracas: sem suavização de bordas, resolução até 1× a da tela, sombras em 1024² e gramado sem os detalhes finos. Trocar recarrega a página (a vista continua onde estava)',
  enable: () => { if (!LITE) setTimeout(reloadKeepingView, 0); },
  disable: () => { if (LITE) setTimeout(reloadKeepingView, 0); },
};
function reloadKeepingView() { savePose(); location.reload(); }
const shadowNearLayer = {
  id: 'sunShadowNear', group: 'Céu e ar', parent: 'sunShadow', name: 'Sombra detalhada perto da câmera', default: true,
  desc: 'segundo mapa de sombra, só nos ~40–160 m em volta da câmera: bordas nítidas de perto. Desligada, fica só a sombra geral (mais borrada de perto) e a GPU desenha a cena uma vez a menos quando a sombra é refeita',
  enable: () => { shadowOpt.near = true; applyShadows(); },
  disable: () => { shadowOpt.near = false; applyShadows(); },
};

const layers = new LayerManager({
  THREE, scene, renderer, camera, world, sky, sun, hemi, keys, cam, sunDir: SUN_DIR, lightDir: LIGHT_DIR,
  active: () => state === 'exploring', hour: () => timeH,
}, layersPanel).add(roadsLayer, sidewalkLayer, ...roadTypeLayers, roadMapLayer, riverBedLayer, airportLayer, vegLayer, satGroundLayer, heightsLayer, overtureLayer, archiLayer, skyLayer, fogLayer, shadowLayer, shadowNearLayer, cloudsLayer, cloudShadowLayer, reflectLayer, windowsLayer, toneLayer, vignetteLayer, flareLayer, ...lifeLayers, soundLayer, parkedLayer, lightingLayer, powerLayer, trafficDebugLayer, liteLayer);
layersPanel.querySelector('.lp-head').after($('time-ctl')); // hora do dia no topo do painel de camadas
const toggleLayers = () => layersPanel.classList.toggle('hidden');
const trafficPanel = initTrafficPanel($('traffic-panel'), [roadMapLayer, trafficDebugLayer].map((l) => ({ ...l, get: () => layers.on.has(l.id), set: (on) => layers.set(l.id, on) })));
$('layers-btn').addEventListener('click', (e) => { e.currentTarget.blur(); toggleLayers(); });
// painel de trânsito aberto: o centro da imagem anda para a direita, para o meio do espaço entre a borda do painel e a
// da tela (setViewOffset desloca a projeção: o clique, o recorte e o que sai na tela continuam batendo). Anda suave.
let viewShift = 0;
function updateViewShift(dt) {
  const el = $('traffic-panel'), W = window.innerWidth, H = window.innerHeight;
  const want = trafficPanel.open ? Math.max(0, Math.min(W * 0.45, el.getBoundingClientRect().right / 2)) : 0;
  if (Math.abs(want - viewShift) < 0.5) { const v = camera.view; if (want === viewShift && (viewShift ? v?.enabled && v.fullWidth === W && v.fullHeight === H : !v?.enabled)) return; viewShift = want; }
  else viewShift += (want - viewShift) * Math.min(1, dt * 8);
  if (viewShift) camera.setViewOffset(W, H, -viewShift, 0, W, H); else camera.clearViewOffset();
}
$('traffic-btn').addEventListener('click', (e) => { e.currentTarget.blur(); trafficPanel.toggle(); });
const archiPanel = initArchiPanel($('archi-panel'), { get: () => layers.on.has('archi'), set: (on) => layers.set('archi', on) });
$('archi-btn').addEventListener('click', (e) => { e.currentTarget.blur(); archiPanel.toggle(); });
// modo depuração: clique em qualquer elemento → origem dos dados, camada e ponto do código (debug/inspect.js)
const inspector = initInspector({ scene, camera, canvas, world, layers, active: () => state === 'exploring', panel: $('inspect-panel'), button: $('inspect-btn') });
$('inspect-btn').addEventListener('click', (e) => { e.currentTarget.blur(); inspector.toggle(); });
// ⚙️ Opções: um botão só na barra; o menu abre por cima dele e fecha ao escolher (ou ao clicar fora)
const optsBtn = $('opts-btn'), optsMenu = $('opts-menu'), helpPanel = $('help-panel');
const setOpts = (open) => { optsMenu.classList.toggle('hidden', !open); optsBtn.classList.toggle('open', open); };
const toggleHelp = () => helpPanel.classList.toggle('hidden');
optsBtn.addEventListener('click', (e) => { e.currentTarget.blur(); setOpts(optsMenu.classList.contains('hidden')); });
optsMenu.addEventListener('click', (e) => { if (e.target.closest('button')) setOpts(false); });
$('help-btn').addEventListener('click', (e) => { e.currentTarget.blur(); toggleHelp(); });
helpPanel.querySelector('[data-close]').addEventListener('click', () => helpPanel.classList.add('hidden'));
window.addEventListener('pointerdown', (e) => { if (!optsMenu.contains(e.target) && e.target !== optsBtn) setOpts(false); });
// ---------------------------------------------------------------- som (life/sound.js): botão e volume na barra
const sndCtl = $('snd-ctl'), sndBtn = $('snd-btn'), sndVol = $('snd-vol');
function toggleSound() { layers.set(soundLayer.id, !layers.on.has(soundLayer.id)); soundUnlock(); syncSound(); }
function syncSound() {
  const { st, voices } = soundState();
  sndBtn.textContent = st === 'off' ? '🔇' : st === 'locked' ? '🔈 ativar' : '🔊';
  sndBtn.classList.toggle('locked', st === 'locked'); sndCtl.classList.toggle('off', st === 'off');
  sndBtn.title = st === 'off' ? 'Som desligado: clique para ligar (K)' : st === 'locked' ? 'O navegador espera um clique para tocar' : `Som ligado (${voices} fontes perto): clique para desligar (K)`;
  if (document.activeElement !== sndVol) sndVol.value = trafficParams.soundVol;
}
sndBtn.addEventListener('click', (e) => { e.currentTarget.blur(); if (soundState().st === 'locked') { soundUnlock(); setTimeout(syncSound, 100); } else toggleSound(); });
sndVol.addEventListener('input', () => { setTraffic('soundVol', +sndVol.value); soundUnlock(); });
setInterval(syncSound, 500); syncSound();
window.addEventListener('keydown', (e) => {
  if (state !== 'exploring' || e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'KeyL') toggleLayers();
  else if (e.code === 'KeyT') trafficPanel.toggle();
  else if (e.code === 'KeyB') archiPanel.toggle();
  else if (e.code === 'KeyI') inspector.toggle();
  else if (e.code === 'KeyH') toggleHelp();
  else if (e.code === 'KeyO') setOpts(optsMenu.classList.contains('hidden'));
  else if (e.code === 'KeyF') toggleVcam('follow');
  else if (e.code === 'KeyC') toggleVcam('ride');
  else if (vcam?.mode === 'ride' && (e.code === 'Equal' || e.code === 'NumpadAdd')) setRideFov(rideFov - 5);       // = aproxima
  else if (vcam?.mode === 'ride' && (e.code === 'Minus' || e.code === 'NumpadSubtract')) setRideFov(rideFov + 5);  // − abre
  else if (e.code === 'KeyG' && drive && !e.repeat) soundHorn();   // buzina
  else if (e.code === 'KeyK' && !e.repeat) toggleSound();
  else if (drive && !e.repeat && trafficParams.driveGTA && (e.code === 'KeyQ' || e.code === 'KeyE')) trafficDrive({ blink: e.code === 'KeyQ' ? -1 : 1 });   // modo livre: Q/E é a alavanca da seta
  else if (drive && !e.repeat && DRIVE_KEYS[e.code] && !trafficParams.driveGTA) trafficDrive(DRIVE_KEYS[e.code]);   // no modo livre A/D é o volante
});

// ---------------------------------------------------------------- câmera presa a um veículo
// Clique num veículo: a câmera já passa a segui-lo. F segue (câmera atrás, em órbita: botão direito gira, roda aproxima), C vai para dentro
// dele (botão direito olha em volta). A mesma tecla, Esc, uma tecla de movimento ou perder o veículo solta.
let vcam = null, vehHintKey = '', tripAuto = false;
const vehHint = $('veh-hint');
// campo de visão de dentro (vertical, °): = / − e a roda; fica guardado. Fora do veículo, sempre FOV
let rideFov = Math.max(30, Math.min(110, +localStorage.getItem('rideFov') || FOV));
function setRideFov(v) { rideFov = Math.round(Math.max(30, Math.min(110, v)) * 10) / 10; localStorage.setItem('rideFov', rideFov); vehHintKey = null; }
function updateFov(dt) {
  const want = vcam?.mode === 'ride' ? rideFov : FOV;
  if (camera.fov === want) return;
  camera.fov = Math.abs(want - camera.fov) < 0.05 ? want : camera.fov + (want - camera.fov) * (1 - Math.exp(-dt * 12));
  camera.updateProjectionMatrix();
}
const gps = initGps({ world });   // a tela do GPS de dentro: as ruas de verdade
const cockpit = new Cockpit(vehicleMirror, (g, p, b, x0, y0, w, h, cy, night) => gps.draw(g, p, b, trafficRoute(), x0, y0, w, h, cy, night));
// giro do painel: o do motor que se ouve; sem som, o mesmo câmbio rodando calado
const rpmGhost = {}, cabRpm = (p, dt) => soundRpm(p.sid) || rpmSilent(rpmGhost, p.ty, p.sid, Math.abs(p.v ?? (p.kmh || 0) / 3.6), p.cab?.ax || 0, p.g || 0, dt); // dentro (C): o olho no banco do motorista de cada tipo e o interior desenhado por cima do mundo
function stopVcam(back) { if (!vcam) return; stopDrive(); if (back) { const b = vcam.back; cam.pos.copy(b.pos); cam.heading = b.h; cam.pitch = b.p; } vcam = null; camVel.set(0, 0, 0); camZoom.set(0, 0, 0); cam.pitch = Math.max(CAM_MIN_PITCH, Math.min(CAM_MAX_PITCH, cam.pitch)); }
function toggleVcam(mode) {
  if (vcam?.mode === mode) { stopVcam(); return; }
  const p = trafficSelectedPose(); if (!p) return;
  vcam = { mode, yaw: 0, pitch: mode === 'follow' ? -16 : cockpitSeat(p.ty, p.left).pitch, dist: vcam?.dist || Math.max(11, p.L * 2.6), h: 180 - p.yaw / DEG, lh: null, lp: 0, back: vcam?.back || { pos: cam.pos.clone(), h: cam.heading, p: cam.pitch } }; // back: a visão de antes, para o Esc
}
function updateVcam(dt) {
  const p = trafficSelectedPose(), v = vcam;
  if (!p) { stopVcam(); return false; }
  if (drive) {   // dirigindo: as teclas são do carro
    const thr = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0); if (thr !== drive.thr) trafficDrive({ thr: (drive.thr = thr) });
    // direção totalmente livre: volante (A/D, setas), freio de mão (Espaço) e a cota do terreno debaixo do carro, a cada quadro
    if (trafficParams.driveGTA) trafficDrive({ steer: (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0), hb: keys.has('Space') ? 1 : 0, gy: world.heightAt(p.x, p.z) ?? null });
  }
  else for (const c of MOVE_KEYS) if (keys.has(c) && !c.startsWith('Shift')) { stopVcam(); return false; }
  if (v.lh != null) { v.yaw += ((cam.heading - v.lh + 540) % 360) - 180; v.pitch = Math.max(-80, Math.min(40, v.pitch + cam.pitch - v.lp)); } // o que o botão direito girou desde o último quadro
  const ride = v.mode === 'ride';
  // dentro, a cabeça segue o rumo do que se dirige (na carreta, o cavalo) e se antecipa um pouco para dentro da curva
  const tgt = ride ? 180 - cockpit.yawOf(p) / DEG - Math.max(-12, Math.min(12, (p.w || 0) * 0.3 / DEG)) : 180 - p.yaw / DEG;
  let dh = tgt - v.h; dh -= Math.round(dh / 360) * 360; v.h += dh * (1 - Math.exp(-dt * (v.mode === 'ride' ? 14 : 4)));
  if (ride) {   // a pose desenhada da carroceria (a mesma da visão F) e a cabeça sobre ela; rumo e inclinação saem da cabeça
    const hd = cockpit.ride(p, dt, v.h, v.yaw, v.pitch); v.pose = p;
    cam.pos.copy(hd.pos); cam.q = hd.q;
    const f = tmpV.set(0, 0, -1).applyQuaternion(hd.q);
    camZoom.set(0, 0, 0); camVel.set(0, 0, 0);
    cam.heading = v.lh = ((Math.atan2(f.x, -f.z) / DEG) % 360 + 360) % 360; cam.pitch = v.lp = Math.asin(Math.max(-1, Math.min(1, f.y))) / DEG;
    return true;
  }
  const heading = (((v.h + v.yaw) % 360) + 360) % 360, pitch = v.pitch + (ride ? Math.atan(p.g) / DEG * Math.cos(v.yaw * DEG) : 0);
  const { f } = axes(heading, pitch);
  v.dist = Math.max(4, Math.min(300, v.dist - camZoom.dot(f)));
  cam.pos.set(p.x, p.y + 1.3, p.z).addScaledVector(f, -v.dist);
  const g = groundAt(cam.pos.x, cam.pos.z); if (cam.pos.y < g + 0.6) cam.pos.y = g + 0.6;
  camZoom.set(0, 0, 0); camVel.set(0, 0, 0);
  cam.heading = v.lh = heading; cam.pitch = v.lp = pitch;
  return true;
}
// ---------------------------------------------------------------- modo dirigir
// Botão direito num veículo: ele passa a ser dirigido pelo usuário, sempre no trilho (a simulação continua cuidando
// de faixa, curva, distância, sinal e preferência — ver MODO DIRIGIR em life/sim.js). W acelera, S freia; A / D ligam
// a seta para a próxima esquina (de novo: outra saída do mesmo lado; a tecla do outro lado: desliga); Q / E trocam
// de faixa ou, em mão dupla, ultrapassam pela contramão e voltam. A câmera é a de seguir (ou a de dentro, com C).
let drive = null;
const DRIVE_KEYS = { KeyA: { turn: -1 }, KeyD: { turn: 1 }, KeyQ: { lane: -1 }, KeyE: { lane: 1 } };
function startDrive() {
  if (!vcam) toggleVcam('follow');
  if (!vcam) return;
  drive = { thr: 0, t: performance.now() }; keys.clear();
  trafficDrive({ on: true, thr: 0 });
}
function stopDrive() { if (!drive) return; drive = null; trafficDrive({ on: false }); }
function updateDrive() {
  const dp = trafficTakeDrivePick();
  if (dp) { if (dp.hit && state === 'exploring') startDrive(); else if (state === 'exploring') sceneCtxShow(dp.x, dp.y); }
  const info = drive ? trafficSelected() : null, d = info?.drive;
  if (drive && !d && performance.now() - drive.t > 800) drive = null;   // a simulação já não o dirige (outro veículo escolhido, veículo perdido)
  const on = !!drive && !!d && state === 'exploring';
  if (!on) { minimap.drive(null); return; }
  const k = d.mph ? 1 / 1.609 : 1, sp = Math.round((d.rev ? d.rkmh : info.kmh) * k);
  minimap.drive({ sp, unit: d.mph ? 'mph' : 'km/h', limit: d.limit, over: sp > d.limit + 2, blink: d.blink });   // velocidade, setas e limite nos cantos do minimapa
}
const minimap = initMinimap({ world });
function updateMinimap(dt) {
  const on = state === 'exploring' && !!vcam, tr = on ? trafficSelected()?.trip : null;
  minimap.update(dt, on, on ? trafficSelectedPose() : null, cam.heading, on ? trafficRoute() : null, tr && !tr.done ? fmtDist(tr.rem) : '');
}
const fmtDist = (m) => (m >= 1000 ? (m / 1000).toFixed(1).replace('.', ',') + ' km' : Math.max(0, Math.round(m / 10) * 10) + ' m');
function updateVehHint() {
  const on = state === 'exploring' && !!trafficSelectedPose(), tr = on ? trafficSelected()?.trip : null;
  // viagem começando: assim que o veículo dela aparece, a câmera passa a segui-lo (modo F)
  if (tripAuto && tr) { if (vcam?.mode !== 'follow') toggleVcam('follow'); if (vcam) tripAuto = false; }
  if (trafficTakePick() && on && !vcam) toggleVcam('follow'); // clique num veículo: já passa a segui-lo (já seguindo ou dentro de outro, troca de veículo e fica no modo)
  const tripTxt = (vcam && trafficWaiting() ? '⏳ Parado: carregando o mapa à frente' + (tr ? ' · ' : '') : '') + (!tr ? '' : tr.done ? '🏁 Você chegou ao destino' : `🧭 Faltam ${fmtDist(tr.rem)} de ${fmtDist(tr.tot)}`);
  const mode = !on ? '' : drive ? 'drive' : vcam ? vcam.mode : 'sel', key = mode && mode !== 'drive' && mode + '|' + tripTxt;   // dirigindo: sem a caixa de instruções
  trafficFollow(!!vcam); trafficDebugHide(!!vcam); // seguindo ou de dentro do veículo, sem os desenhos de depuração na frente
  if (key === vehHintKey) return;
  vehHintKey = key; vehHint.classList.toggle('hidden', !key);
  vehHint.innerHTML = (tripTxt ? `<b>${tripTxt}</b> · ` : '') + (mode === 'follow' ? 'Seguindo o veículo · <kbd>F</kbd> soltar · <kbd>C</kbd> câmera do veículo · <kbd>Esc</kbd> voltar · Botão direito: girar · Roda: distância · <kbd>M</kbd> minimapa'
    : mode === 'ride' ? `Câmera do veículo · <kbd>C</kbd> soltar · <kbd>F</kbd> seguir · <kbd>Esc</kbd> voltar · Botão direito: olhar em volta · <kbd>=</kbd> <kbd>−</kbd> / roda: campo de visão (${Math.round(rideFov)}°) · <kbd>M</kbd> minimapa`
    : mode ? 'Veículo selecionado · <kbd>F</kbd> seguir · <kbd>C</kbd> câmera do veículo · Botão direito nele: dirigir' : '');
}

// ---------------------------------------------------------------- laço
// medidor no canto: FPS e o pior quadro do último meio segundo; com ?stats, também draws, triângulos e blocos.
// O texto só muda 2×/s (mexer no DOM a cada quadro também custa).
const statsFull = new URLSearchParams(location.search).has('stats');
const stats = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'stats3d' }));
let last = performance.now(), loadT0 = 0, frames = 0, fpsT = last, fps = 0, worstDt = 0, wuT = 0, wuPose = NaN;
// ?stats: onde vai o tempo. CPU por etapa (média do meio segundo), GPU de verdade (consulta de tempo da placa,
// quando o navegador dá) e, a cada 2 s, os triângulos por tipo de objeto (antes do recorte pela câmera).
const prof = statsFull ? { cpu: { cam: 0, upd: 0, pump: 0, sol: 0, camadas: 0, render: 0, total: 0 }, n: 0, gpu: 0, gn: 0, q: [], shadow: 0, tris: '', trisT: 0 } : null;
const glx = renderer.getContext(), tq = prof && glx.getExtension('EXT_disjoint_timer_query_webgl2');
let pT = 0;
const pmark = (k) => { if (!prof) return; const t = performance.now(); prof.cpu[k] += t - pT; pT = t; };
function trisByKind() {
  const m = new Map(), sh = new Map();
  scene.traverseVisible((o) => {
    if (!(o.isMesh || o.isLine || o.isPoints) || !o.geometry) return;
    const g = o.geometry, base = (g.index ? g.index.count : g.attributes.position?.count ?? 0) / 3;
    const n = base * (o.isInstancedMesh ? o.count : 1);
    let k = null; for (let q = o; q && !k; q = q.parent) k = q.userData.src;
    k ??= o.name || o.type;
    m.set(k, (m.get(k) || 0) + n);
    if (o.castShadow) sh.set(k, (sh.get(k) || 0) + n);
  });
  const fmt = (mp) => [...mp].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => `${k} ${(n / 1e6).toFixed(2)}M`).join(' · ');
  return `tri: ${fmt(m)}\nsombra (×2 cascatas): ${fmt(sh)}`;
}
renderer.setAnimationLoop(() => {
  if (state !== 'exploring' && state !== 'loading') { stats.hidden = true; minimap.update(0, false); return; }
  stats.hidden = false;
  const now = performance.now();
  pT = now;
  const rawDt = now - last;
  const dt = Math.min(0.1, rawDt / 1000);
  last = now;
  trafficFrame(dt); // relógio do trânsito: antes da câmera que segue o veículo e do desenho dele
  if (state === 'exploring') {
    cam.q = null;   // só a câmera de dentro rola; quem não a define volta ao lookAt
    if (!(vcam && updateVcam(dt))) updateCam(dt);
    updateFov(dt);
    adaptResolution(now, rawDt);
    if (timePlay && !trafficWaiting()) { const h = timeH + dt * 0.4; if (h >= 24) wx.day++; setTime(h, false); } // um dia inteiro em 1 minuto
  }
  const g = groundAt(cam.pos.x, cam.pos.z);
  if (world.heightAt(cam.pos.x, cam.pos.z) != null) lastGround = g;
  pmark('cam');
  updateViewShift(dt);
  applyCamera(); // a matriz da câmera em dia: o mundo monta só o que ela enxerga
  // quadtree: refeito com a câmera andando (até ~15×/s) ou a cada 200 ms parado; na carga, todo quadro
  const pose = cam.pos.x + cam.pos.y * 7 + cam.pos.z * 13 + cam.heading * 17 + cam.pitch * 19;
  const moved = Math.abs(pose - wuPose) > 0.05;
  if (state === 'loading' || now - wuT > (moved ? 66 : 200)) {
    wuT = now; wuPose = pose;
    world.update(cam.pos, g, cam.heading, cam.pitch, camera);
  }
  pmark('upd');
  world.pump();
  pmark('pump');
  if (now < safeUntil && now - safeT > 200) { // abertura: tira a câmera de dentro de prédio/morro enquanto os blocos chegam
    safeT = now;
    if (state === 'exploring' && (keys.size || camDrag || vcam || camZoom.lengthSq() > 0.01)) safeUntil = 0; // o usuário assumiu
    else keepCameraClear();
  }
  applyCamera(); updateDrive(); updateVehHint(); updateMinimap(dt);
  updateSunAndView(g);
  atmo.uTime.value += dt; updateClouds(dt); atmo.uFogBase.value = g; atmo.uFogFar.value = scene.fog.far;
  pmark('sol');
  layers.update(dt);
  pmark('camadas');
  if (prof && (sun.shadow.needsUpdate || sunNear.shadow.needsUpdate)) prof.shadow++;
  let gq = null;
  if (tq && prof.q.length < 4) { gq = glx.createQuery(); glx.beginQuery(tq.TIME_ELAPSED_EXT, gq); }
  renderer.render(scene, camera);
  const inside = state === 'exploring' && vcam?.mode === 'ride' && vcam.pose;
  if (inside) cockpit.draw(renderer, camera, vcam.pose, { scene, hemi, sun, rpm: cabRpm(vcam.pose, dt), timeH }, dt);
  soundCabin(inside ? cockpit.cabin(vcam.pose) : null);   // som de dentro: abafado, o próprio motor pelo cofre
  if (gq) { glx.endQuery(tq.TIME_ELAPSED_EXT); prof.q.push(gq); }
  pmark('render');
  if (prof) {
    prof.cpu.total += performance.now() - now; prof.n++;
    while (prof.q.length && glx.getQueryParameter(prof.q[0], glx.QUERY_RESULT_AVAILABLE)) {
      const q = prof.q.shift();
      if (!glx.getParameter(tq.GPU_DISJOINT_EXT)) { prof.gpu += glx.getQueryParameter(q, glx.QUERY_RESULT) / 1e6; prof.gn++; }
      glx.deleteQuery(q);
    }
  }

  frames++;
  if (rawDt > worstDt) worstDt = rawDt;
  if (now - fpsT > 500) {
    fps = Math.round((frames * 1000) / (now - fpsT)); frames = 0; fpsT = now;
    const i = renderer.info.render;
    stats.textContent = `${fps} fps · pior ${worstDt.toFixed(0)} ms` + (statsFull ? ` · ${i.calls} draws · ${(i.triangles / 1e6).toFixed(2)} M tri · px ${renderer.getPixelRatio().toFixed(2)} · blocos ${world.visible.size}/${world.chunks.size} · faltam ${world.missing}` : '');
    stats.classList.toggle('slow', fps < 30);
    worstDt = 0;
    if (prof && prof.n) {
      const c = prof.cpu, n = prof.n, f = (k) => (c[k] / n).toFixed(1);
      if (now - prof.trisT > 2000) { prof.trisT = now; prof.tris = trisByKind(); }
      stats.textContent += `\nCPU ${f('total')} ms = câmera ${f('cam')} · quadtree ${f('upd')} · blocos chegando ${f('pump')} · sol/sombra ${f('sol')} · camadas ${f('camadas')} · render ${f('render')}`
        + `\nGPU ${tq ? (prof.gn ? (prof.gpu / prof.gn).toFixed(1) + ' ms' : '…') : 'sem medição neste navegador'} · sombras refeitas ${(prof.shadow * 2).toFixed(0)}/s`
        + `\n${prof.tris}`;
      for (const k in c) c[k] = 0;
      prof.n = 0; prof.gpu = 0; prof.gn = 0; prof.shadow = 0;
    }
  }
  if (now - healthT > 500) { healthT = now; health = glLost ? { level: 'error', text: 'A placa de vídeo reiniciou o 3D (contexto WebGL perdido) — recarregue a página se a imagem não voltar' } : world.health(); }
  if (state === 'loading') {
    const done = world.stats.built, need = done + (world.nearMissing || 0);
    setProgress(need ? done / need : 0);
    $('message-text').textContent = health ? `⚠ ${health.text}` : loadingText; // problema aparece no próprio quadro de carga
    if (world.centerReady || (world.nearMissing === 0 && done > 0) || now - loadT0 > 15000) finishLoading(); // o resto carrega com a cena aberta
  } else if (state === 'exploring') {
    // aviso no canto: problema (com cor) tem precedência sobre o "carregando"
    const box = $('loading-more');
    box.classList.toggle('hidden', !world.missing && !health);
    box.classList.toggle('warn', health?.level === 'warn');
    box.classList.toggle('error', health?.level === 'error');
    $('loading-more-text').textContent = health ? `⚠ ${health.text}${world.missing ? ` · faltam ${world.missing} blocos` : ''}` : `Carregando blocos… (${world.missing})`;
  }
});
// aviso de problema na carga (world.health) e WebGL perdido; checado a cada 0,5 s
let health = null, healthT = 0, glLost = false, loadingText = '';
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); glLost = true; console.error('[webgl] contexto perdido'); });
canvas.addEventListener('webglcontextrestored', () => { glLost = false; });

// ---------------------------------------------------------------- abertura segura
// A câmera não pode nascer dentro de um prédio nem enterrada no relevo. Os prédios só existem depois que os
// blocos chegam, então isto roda durante a carga e nos primeiros segundos (até o usuário mexer): olha o que há
// na vertical da câmera e, se ela está dentro de algo, recua ao longo da visão (o ponto olhado fica no centro)
// até ficar livre; sem saída assim, sobe.
const ROOF_CLEAR = 8;               // folga acima do telhado
let safeUntil = 0, safeT = 0;
const downRay = new THREE.Raycaster(), DOWN = new THREE.Vector3(0, -1, 0), rayO = new THREE.Vector3();
downRay.far = 40000;
/** altura livre mínima para a câmera em (x, z): telhado + folga, ou chão + olho; null se o bloco ainda não chegou */
function clearAt(x, z, objs) {
  downRay.set(rayO.set(x, 20000, z), DOWN);
  const hit = downRay.intersectObjects(objs, false)[0];
  if (!hit) return null;
  return hit.point.y + (hit.object.userData.solid ? ROOF_CLEAR : EYE);
}
function keepCameraClear() {
  const objs = world.pickables(), p = cam.pos, need = clearAt(p.x, p.z, objs);
  if (need == null || p.y >= need) return;
  const { f } = axes(cam.heading, cam.pitch);
  for (let d = 10; d <= 3000; d *= 1.35) {
    const x = p.x - f.x * d, y = p.y - f.y * d, z = p.z - f.z * d, n = clearAt(x, z, objs);
    if (n != null && y >= n) { p.set(x, y, z); camVel.set(0, 0, 0); return; }
  }
  p.y = need; camVel.set(0, 0, 0);
}

// ---------------------------------------------------------------- abrir cenário
async function openScene(ll, restore = null) {
  ll = { lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6) };
  sceneLL = ll;
  state = 'loading';
  endPicking();
  loadingText = currentPlace?.name || `${ll.lat.toFixed(4)}, ${ll.lng.toFixed(4)}`;
  showProgress('Montando o cenário', loadingText);
  canvas.classList.remove('hidden');
  attrib.classList.remove('hidden');
  $('map').style.visibility = 'hidden';
  $('viewer-ui').classList.add('hidden');
  world.setOrigin(ll.lng, ll.lat);
  sceneLat = ll.lat;
  updateSun();
  if (!restore) rollWeather();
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
  camZoom.set(0, 0, 0); camVel.set(0, 0, 0);
  safeUntil = Infinity; // ver keepCameraClear
  loadT0 = performance.now();
  last = loadT0;
  opened = true;
  const url = new URL(location.href);
  url.searchParams.set('lat', ll.lat.toFixed(6)); url.searchParams.set('lng', ll.lng.toFixed(6)); url.searchParams.delete('cam'); url.searchParams.delete('t');
  history.replaceState(null, '', url);
}
function finishLoading() {
  hideMessage();
  safeUntil = performance.now() + 10000; // blocos detalhados (prédios altos) ainda chegam nos primeiros segundos
  state = 'exploring';
  $('place-name').textContent = currentPlace?.name || '';
  $('viewer-ui').classList.remove('hidden');
}

// ---------------------------------------------------------------- escolha do ponto
function startPicking(place, mode = null) { // sem lugar: volta ao mapa onde ele estava
  if (place) currentPlace = place;
  state = 'picking';
  hideMessage();
  canvas.classList.add('hidden');
  attrib.classList.add('hidden');
  $('loading-more').classList.add('hidden');
  $('map').style.visibility = '';
  map.resize();
  if (place) map.jumpTo({ center: [place.lng, place.lat], zoom: 15.5 });
  document.body.classList.add('picking');
  $('viewer-ui').classList.add('hidden');
  setOpts(false); helpPanel.classList.add('hidden'); sceneCtxHide();
  setPickMode(mode || pickMode);
}
function endPicking() {
  document.body.classList.remove('picking');
  $('trip-panel').classList.add('hidden');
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
  if (pickMode === 'trip') {
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const alt = map.getLayer('trip-alt-casing') ? map.queryRenderedFeatures([[x - 5, y - 5], [x + 5, y + 5]], { layers: ['trip-alt-casing'] })[0] : null;
    if (alt) tripSelect(alt.properties.i); else tripClick({ lng: ll.lng, lat: ll.lat }, x, y); // clique numa rota cinza: escolhe essa
  }
  else gmPlace({ lng: ll.lng, lat: ll.lat }, false); // pesquisa: o clique põe um pino e abre o cartão do lugar
});

// ---------------------------------------------------------------- viagem (rotas no mapa, como num aplicativo de mapas)
// Painel de rotas no mapa de escolha: campos de partida e destino com busca de endereço (ou clique no mapa), pinos
// arrastáveis, rotas alternativas desenhadas e listadas com tempo e distância. "Iniciar" monta o cenário na partida,
// põe o veículo no começo da rota escolhida e a câmera passa a segui-lo (modo F).
let pickMode = 'search'; // search (barra de pesquisa + cartão do lugar) | trip (partida e destino)
const trip = { a: null, b: null, ma: null, mb: null, routes: [], sel: 0, seq: 0, vt: 'sedan', sugT: 0, sugSeq: 0, sug: [], ctxLL: null, ctxOpen: false };
const TRIP_LAYER = { sedan: 'life-cars', suv: 'life-cars', moto: 'life-motos', bus: 'life-bus', truck: 'life-trucks' };
const TRIP_ICON = { sedan: '🚗', suv: '🚙', moto: '🏍️', bus: '🚌', truck: '🚚' };
const tin = { a: $('trip-in-a'), b: $('trip-in-b') }, tripCtx = $('trip-ctx');
const fmtDur = (s) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : ''); };
const llText = (ll) => `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;

function setPickMode(mode) {
  pickMode = mode === 'trip' ? 'trip' : 'search';
  $('trip-panel').classList.toggle('hidden', state !== 'picking');
  $('trip-panel').classList.toggle('dir', pickMode === 'trip');
  tripSugHide(); tripCtxHide();
}
const tripVts = [...$('trip-modes').querySelectorAll('[data-vt]')];
for (const b of tripVts) b.addEventListener('click', () => {
  trip.vt = b.dataset.vt;
  for (const o of tripVts) o.classList.toggle('on', o === b);
  tripList();
});
// "Rotas": abre partida e destino; a partida já vem com a localização atual, quando conhecida
function tripOpen(dest = null) {
  setPickMode('trip');
  if (dest) tripSet('b', dest, dest.label);
  if (!trip.a && myLL) tripSet('a', myLL, 'Seu local');
}
$('trip-back').addEventListener('click', () => setPickMode('search'));

// pesquisa: um campo só; escolher um resultado (ou clicar no mapa) põe um pino e abre o cartão do lugar
const gm = { p: null, mk: null }, gin = $('gm-in');
function gmPlace(p, fly) {
  if (trip.ctxOpen) { tripCtxHide(); return; }
  const pt = gm.p = { lng: p.lng, lat: p.lat, name: p.name || llText(p), sub: p.sub || '', label: p.label || null };
  if (gm.mk) gm.mk.setLngLat([p.lng, p.lat]);
  else { const el = tripMarkerEl('b'); el.classList.add('gm-mk'); gm.mk = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(map); }
  const show = () => { $('gm-name').textContent = pt.name; $('gm-sub').textContent = pt.sub || llText(pt); gin.value = pt.label || pt.name; };
  show(); tripSugHide();
  $('gm-card').classList.remove('hidden'); $('gm-x').classList.remove('hidden');
  if (!p.label) reversePlace(p).then((name) => { if (gm.p === pt && name) { pt.name = pt.label = name; show(); } }).catch(() => {});
  if (fly) map.easeTo({ center: [p.lng, p.lat], zoom: Math.max(map.getZoom(), 15.5), offset: [innerWidth > 900 ? 200 : 0, 0], duration: 600 });
}
function gmClear() { gm.mk?.remove(); gm.mk = null; gm.p = null; gin.value = ''; $('gm-card').classList.add('hidden'); $('gm-x').classList.add('hidden'); tripSugHide(); }
gin.addEventListener('focus', () => gin.select());
gin.addEventListener('input', () => {
  clearTimeout(trip.sugT);
  const q = gin.value.trim(), seq = ++trip.sugSeq;
  $('gm-x').classList.toggle('hidden', !q && !gm.p);
  if (q.length < 3) { tripSugHide(); return; }
  trip.sugT = setTimeout(async () => {
    try {
      const c = map.getCenter(), list = await searchPlaces(q, { lng: c.lng, lat: c.lat });
      if (seq === trip.sugSeq && document.activeElement === gin) tripSugShow('s', list);
    } catch { /* sem sugestões: segue valendo o clique no mapa */ }
  }, 300);
});
gin.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { gin.blur(); return; }
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const m = gin.value.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/); // "lat, lng" digitado
  if (m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180) { gin.blur(); gmPlace({ lat: +m[1], lng: +m[2] }, true); }
  else if (trip.sug.length) { const p = trip.sug[0]; gin.blur(); gmPlace(p, true); }
});
gin.addEventListener('blur', () => { trip.sugSeq++; setTimeout(tripSugHide, 150); });
$('gm-x').addEventListener('click', gmClear);
$('gm-dir').addEventListener('click', () => tripOpen());
$('gm-route').addEventListener('click', () => { const p = gm.p; gmClear(); tripOpen(p && { ...p, label: p.label || p.name }); });
$('gm-open').addEventListener('click', () => {
  const p = gm.p; if (!p) return;
  if (vcam) stopVcam();
  cancelTrip(); tripAuto = false;
  currentPlace = { name: p.label ? p.name : '', lng: p.lng, lat: p.lat };
  openScene(p);
});

// pinos: partida = círculo branco de aro escuro; destino = pino vermelho (a ponta marca o lugar)
function tripMarkerEl(which) {
  const el = document.createElement('div');
  el.className = 'trip-mk trip-mk-' + which;
  el.innerHTML = which === 'a' ? '<span></span>'
    : '<svg viewBox="0 0 28 42" width="28" height="42"><path d="M14 1C6.8 1 1 6.8 1 14c0 9.6 13 27 13 27s13-17.400 13-27C27 6.800 21.200 1 14 1z" fill="#ea4335" stroke="#a50e0e" stroke-width="1.5"/><circle cx="14" cy="14" r="5" fill="#7a0b0b"/></svg>';
  return el;
}
function tripSet(which, ll, label = null) {
  const mk = 'm' + which;
  trip[which] = ll ? { lng: ll.lng, lat: ll.lat, label } : null;
  if (!ll) { trip[mk]?.remove(); trip[mk] = null; tin[which].value = ''; }
  else {
    if (trip[mk]) trip[mk].setLngLat([ll.lng, ll.lat]);
    else {
      trip[mk] = new maplibregl.Marker({ element: tripMarkerEl(which), draggable: true, anchor: which === 'a' ? 'center' : 'bottom' }).setLngLat([ll.lng, ll.lat]).addTo(map);
      trip[mk].on('dragend', () => { const p = trip[mk].getLngLat(); tripSet(which, { lng: p.lng, lat: p.lat }); });
    }
    tin[which].value = label || llText(ll);
    if (!label) { // clique ou arrasto: o endereço do ponto vem depois
      const pt = trip[which];
      reversePlace(ll).then((name) => { if (trip[which] === pt && name) { pt.label = name; if (document.activeElement !== tin[which]) tin[which].value = name; } }).catch(() => {});
    }
  }
  for (const w of ['a', 'b']) tin[w].parentElement.classList.toggle('has', !!trip[w]);
  tripRoute();
}
// clique no mapa: preenche a partida, depois o destino; com os dois postos, abre o menu "rotas a partir daqui / até aqui"
function tripClick(ll, x, y) {
  if (trip.ctxOpen) { tripCtxHide(); return; }
  if (!trip.a) tripSet('a', ll); else if (!trip.b) tripSet('b', ll); else tripCtxShow(x, y, ll);
}
function tripCtxShow(x, y, ll) {
  trip.ctxLL = { lng: ll.lng, lat: ll.lat }; trip.ctxOpen = true;
  tripCtx.classList.remove('hidden');
  tripCtx.style.left = Math.min(x, innerWidth - tripCtx.offsetWidth - 8) + 'px'; tripCtx.style.top = Math.min(y, innerHeight - tripCtx.offsetHeight - 8) + 'px';
}
function tripCtxHide() { tripCtx.classList.add('hidden'); trip.ctxOpen = false; }
for (const b of tripCtx.children) b.addEventListener('click', () => {
  const ll = trip.ctxLL; tripCtxHide(); if (!ll) return;
  if (pickMode !== 'trip') { gmClear(); setPickMode('trip'); }
  tripSet(b.dataset.w, ll);
  if (b.dataset.w === 'b' && !trip.a && myLL) tripSet('a', myLL, 'Seu local');
});
map.on('contextmenu', (e) => { if (state !== 'picking') return; e.preventDefault(); tripCtxShow(e.point.x, e.point.y, e.lngLat); });
map.on('movestart', tripCtxHide);

// busca de endereço nos campos
function tripSugHide() { $('trip-sug').classList.add('hidden'); trip.sug = []; }
function tripSugShow(which, list) {
  const box = $('trip-sug'); box.textContent = ''; trip.sug = list;
  for (const p of list) {
    const b = document.createElement('button'); b.type = 'button';
    b.innerHTML = '<i>📍</i><span><b></b><small></small></span>';
    b.querySelector('b').textContent = p.name; b.querySelector('small').textContent = p.sub;
    b.addEventListener('mousedown', (e) => e.preventDefault()); // não tira o foco do campo antes do clique
    b.addEventListener('click', () => { if (which === 's') { gin.blur(); gmPlace(p, true); } else tripChoose(which, p); });
    box.appendChild(b);
  }
  box.classList.toggle('hidden', !list.length);
}
function tripChoose(which, p) {
  tripSugHide(); tin[which].blur();
  tripSet(which, p, p.label);
  if (!(trip.a && trip.b)) map.easeTo({ center: [p.lng, p.lat], zoom: Math.max(map.getZoom(), 15), duration: 500 });
}
for (const which of ['a', 'b']) {
  const el = tin[which];
  el.addEventListener('focus', () => el.select());
  el.addEventListener('input', () => {
    clearTimeout(trip.sugT);
    const q = el.value.trim(), seq = ++trip.sugSeq;
    if (q.length < 3) { tripSugHide(); return; }
    trip.sugT = setTimeout(async () => {
      try {
        const c = map.getCenter(), list = await searchPlaces(q, { lng: c.lng, lat: c.lat });
        if (seq === trip.sugSeq && document.activeElement === el) tripSugShow(which, list);
      } catch { /* sem sugestões: segue valendo o clique no mapa */ }
    }, 300);
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { el.blur(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const m = el.value.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/); // "lat, lng" digitado
    if (m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180) { tripSugHide(); el.blur(); tripSet(which, { lat: +m[1], lng: +m[2] }); }
    else if (trip.sug.length) tripChoose(which, trip.sug[0]);
  });
  el.addEventListener('blur', () => { trip.sugSeq++; setTimeout(tripSugHide, 150); el.value = trip[which] ? trip[which].label || llText(trip[which]) : ''; });
  el.parentElement.querySelector('.trip-x').addEventListener('click', () => tripSet(which, null));
}

// rotas: a escolhida em azul por cima, as alternativas em cinza (clicáveis no mapa e na lista)
function tripDraw() {
  const draw = () => {
    const feats = trip.routes.map((r, i) => ({ type: 'Feature', properties: { i }, geometry: { type: 'LineString', coordinates: r.coords } }));
    const fc = (f) => ({ type: 'FeatureCollection', features: f });
    const sel = fc(feats.filter((f) => f.properties.i === trip.sel)), alt = fc(feats.filter((f) => f.properties.i !== trip.sel));
    if (!map.getSource('trip')) {
      const round = { 'line-cap': 'round', 'line-join': 'round' };
      map.addSource('trip-alt', { type: 'geojson', data: alt });
      map.addSource('trip', { type: 'geojson', data: sel });
      map.addLayer({ id: 'trip-alt-casing', type: 'line', source: 'trip-alt', layout: round, paint: { 'line-color': '#6f7b8a', 'line-width': 9 } });
      map.addLayer({ id: 'trip-alt-line', type: 'line', source: 'trip-alt', layout: round, paint: { 'line-color': '#bcc6d4', 'line-width': 6 } });
      map.addLayer({ id: 'trip-casing', type: 'line', source: 'trip', layout: round, paint: { 'line-color': '#1238a8', 'line-width': 10 } });
      map.addLayer({ id: 'trip-line', type: 'line', source: 'trip', layout: round, paint: { 'line-color': '#1a73e8', 'line-width': 6.5 } });
    } else { map.getSource('trip').setData(sel); map.getSource('trip-alt').setData(alt); }
  };
  try { draw(); } catch { map.once('idle', () => { try { draw(); } catch (e) { console.warn('[viagem] desenho da rota:', e); } }); } // estilo do mapa ainda carregando
}
function tripList() {
  const box = $('trip-routes'); if (!trip.routes.length) return;
  box.textContent = '';
  trip.routes.forEach((r, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'trip-route' + (i === trip.sel ? ' on' : '');
    b.innerHTML = `<i>${TRIP_ICON[trip.vt]}</i><span class="rt-main"><b>${fmtDur(r.dur)}</b><small></small></span><span class="rt-dist">${fmtDist(r.dist)}</span>`;
    b.querySelector('small').textContent = (r.name ? 'via ' + r.name : 'rota ' + (i + 1)) + (i === 0 && trip.routes.length > 1 ? ' · mais rápida' : '');
    b.addEventListener('click', () => tripSelect(i));
    box.appendChild(b);
  });
}
function tripSelect(i) { trip.sel = i; tripList(); tripDraw(); }
function tripMsg(text, err = false) { const box = $('trip-routes'), d = document.createElement('div'); d.className = 'trip-msg' + (err ? ' err' : ''); d.textContent = text; box.textContent = ''; if (text) box.appendChild(d); }
async function tripRoute() {
  const seq = ++trip.seq;
  trip.routes = []; trip.sel = 0; $('trip-go').disabled = true; tripDraw();
  if (!trip.a || !trip.b) { tripMsg(''); return; }
  tripMsg('Calculando rotas…');
  try {
    const rs = await fetchRoutes(trip.a, trip.b);
    if (seq !== trip.seq) return;
    if (rs[0].dist < 60) throw new Error('o ponto de partida e o destino estão perto demais');
    trip.routes = rs; tripList(); tripDraw(); $('trip-go').disabled = false;
    const bb = new maplibregl.LngLatBounds(); for (const r of rs) for (const c of r.coords) bb.extend(c);
    map.fitBounds(bb, { padding: { top: 130, bottom: 70, left: Math.min(450, innerWidth * 0.45), right: 70 }, maxZoom: 16.5, duration: 600 });
  } catch (e) {
    if (seq !== trip.seq) return;
    tripMsg('Não foi possível calcular a rota: ' + e.message, true);
  }
}
$('trip-clear').addEventListener('click', () => { tripSet('a', null); tripSet('b', null); });
$('trip-swap').addEventListener('click', () => { const a = trip.a, b = trip.b; tripSet('a', b, b?.label); tripSet('b', a, a?.label); });
$('trip-go').addEventListener('click', () => {
  const r = trip.routes[trip.sel]; if (!r) return;
  const vt = trip.vt, o = r.coords[0];
  layers.set('roads', true); layers.set(TRIP_LAYER[vt] || 'life-cars', true); // a viagem precisa das ruas e do tipo de veículo ligados
  if (vcam) stopVcam();
  currentPlace = { name: trip.b?.label ? 'Viagem para ' + trip.b.label : 'Viagem', lng: o[0], lat: o[1] };
  tripAuto = true;
  openScene({ lng: o[0], lat: o[1] });
  startTrip(r.coords, vt);
});

// ---------------------------------------------------------------- interface
function showMessage(title, text) {
  $('progress').classList.add('hidden');
  $('message-title').textContent = title;
  $('message-text').textContent = text;
  $('message').classList.remove('hidden');
}
function showProgress(title, text) {
  showMessage(title, text);
  $('progress').classList.remove('hidden');
  setProgress(0);
}
function setProgress(fr) {
  const pct = Math.round(Math.min(1, fr) * 100);
  $('progress-bar').style.width = `${pct}%`;
  $('progress-pct').textContent = `${pct}%`;
}
function hideMessage() { $('message').classList.add('hidden'); }
// do cenário para o mapa (centrado onde a câmera está) e de volta
function toMap() { const c = world.toLngLat(cam.pos.x, cam.pos.z); startPicking({ name: currentPlace?.name || '', lng: c.lng ?? c[0], lat: c.lat ?? c[1] }); }
function resume() {
  if (opened) {
    endPicking();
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
    if (!sceneCtx.classList.contains('hidden')) sceneCtxHide();
    else if (!optsMenu.classList.contains('hidden')) setOpts(false);
    else if (!helpPanel.classList.contains('hidden')) helpPanel.classList.add('hidden');
    else if (state === 'exploring' && drive) stopDrive(); // Esc dirigindo: solta o volante (o veículo volta a andar sozinho, a câmera continua nele)
    else if (state === 'exploring' && vcam) stopVcam(true); // Esc primeiro solta a câmera do veículo e volta para a visão de antes
    else if (state === 'exploring') toMap();
    else if (state === 'picking') resume();
  }
});

// ---------------------------------------------------------------- posição salva (recarregar não reseta)
const POSE = 'mapsgame.pose.v1';
let sceneLL = null;
function savePose() {
  if (state !== 'exploring' || !sceneLL) return;
  const p = { lat: sceneLL.lat, lng: sceneLL.lng, name: currentPlace?.name || '', x: cam.pos.x, y: cam.pos.y, z: cam.pos.z, h: cam.heading, p: cam.pitch };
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
  if (cp.length === 5 && cp.every(Number.isFinite)) saved = { name: saved?.name || '', x: cp[0], y: cp[1], z: cp[2], h: cp[3], p: cp[4] };
  currentPlace = found || { name: saved?.name || '' };
  openScene(ll, saved);
} else if (found) {
  startPicking(found, 'search');
} else {
  // entrada normal: o mapa com a barra de pesquisa, centrado na localização atual (sem permissão, fica no último lugar visto)
  const saved = loadPose(null);
  startPicking(saved ? { name: saved.name, lng: saved.lng, lat: saved.lat } : CITIES[0], 'search');
  if (saved) {
    const b = $('gm-last');
    b.textContent = '↩ Continuar de onde parei' + (saved.name ? ' — ' + saved.name : '');
    b.classList.remove('hidden');
    b.addEventListener('click', () => { currentPlace = { name: saved.name }; cancelTrip(); tripAuto = false; openScene({ lat: saved.lat, lng: saved.lng }, saved); });
  }
  map.once('load', () => locateMe());
}

// depuração no console
window.viewer = { layers, atmo,
  map, world, renderer, scene, camera, cam, openScene, startPicking, adaptRes,
  get state() { return state; },
  get fps() { return fps; },
};
