// MINIMAPA: visão de cima num círculo no canto da tela, como nos jogos, enquanto a câmera acompanha um veículo
// (seguindo ou de dentro). É um segundo MapLibre, pequeno e sem interação própria: centrado no veículo, girando com a
// câmera (ou com o norte para cima), com a rota dele por cima. Roda do mouse / + − mudam o zoom; M esconde.
// O mapa só é criado na primeira vez que aparece, e fica parado (sem quadros) enquanto escondido.

const STORE = 'mapsgame.minimap.v1';
const ZMIN = 12, ZMAX = 19;
const ROUTE_HZ = 4; // a rota muda devagar: refeita ~4×/s (a posição do veículo, todo quadro)

export function initMinimap({ world }) {
  let opt = { zoom: 16.5, north: false, hidden: false };
  try { opt = { ...opt, ...JSON.parse(localStorage.getItem(STORE) || '{}') }; } catch { /* sem armazenamento */ }
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(opt)); } catch { /* idem */ } };

  const box = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'minimap', className: 'hidden' }));
  box.innerHTML = `<div class="mm-map"></div>
    <svg class="mm-car" viewBox="-12 -12 24 24"><path d="M0,-10 L7.5,8 L0,4 L-7.5,8 Z"/></svg>
    <button type="button" class="mm-n" title="Norte para cima / girar com a câmera">N</button>
    <button type="button" class="mm-in" title="Aproximar (+)">+</button>
    <button type="button" class="mm-out" title="Afastar (−)">−</button>
    <span class="mm-dist"></span>
    <span class="mm-attr">© OpenFreeMap © OpenStreetMap</span>
    <div class="mm-drive hidden"><span class="mm-arrow l">◀</span><span class="mm-arrow r">▶</span>
      <span class="mm-limit" title="Limite da via">50</span><div class="mm-speed"><b>0</b><small>km/h</small></div></div>`;
  const el = (c) => box.querySelector(c);
  const car = el('.mm-car'), nBtn = el('.mm-n'), distEl = el('.mm-dist');
  let map = null, ready = false, zoom = opt.zoom, shown = false, avail = false, routeT = 0, lastVer = null, tripXZ = null, tripLL = null;

  const setZoom = (z) => { opt.zoom = Math.max(ZMIN, Math.min(ZMAX, z)); save(); };
  box.addEventListener('wheel', (e) => { e.preventDefault(); e.stopPropagation(); setZoom(opt.zoom - e.deltaY * 0.0025); }, { passive: false });
  for (const [c, f] of [['.mm-in', () => setZoom(Math.round(opt.zoom * 2 + 1) / 2)], ['.mm-out', () => setZoom(Math.round(opt.zoom * 2 - 1) / 2)],
    ['.mm-n', () => { opt.north = !opt.north; save(); }]]) {
    el(c).addEventListener('click', (e) => { e.currentTarget.blur(); f(); });
  }
  box.addEventListener('pointerdown', (e) => e.stopPropagation()); // clique no minimapa não escolhe nada no 3D
  window.addEventListener('keydown', (e) => {
    if (!avail) return;
    if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'KeyM') { opt.hidden = !opt.hidden; save(); }
    else if (e.code === 'Equal' || e.code === 'NumpadAdd') setZoom(Math.round(opt.zoom * 2 + 1) / 2);
    else if (e.code === 'Minus' || e.code === 'NumpadSubtract') setZoom(Math.round(opt.zoom * 2 - 1) / 2);
  });

  function create(center) {
    map = new maplibregl.Map({
      container: el('.mm-map'), style: 'https://tiles.openfreemap.org/styles/liberty', center, zoom,
      interactive: false, attributionControl: false, fadeDuration: 0, pitchWithRotate: false,
    });
    map.on('styleimagemissing', (e) => { if (!map.hasImage(e.id)) map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) }); });
    map.on('load', () => {
      for (const l of map.getStyle().layers) if (l.type === 'fill-extrusion') map.setLayoutProperty(l.id, 'visibility', 'none'); // de cima, prédios em 3D só atrapalham
      const empty = { type: 'FeatureCollection', features: [] };
      for (const id of ['mm-done', 'mm-trip', 'mm-ahead', 'mm-dest', 'mm-alt', 'mm-int', 'mm-tip']) map.addSource(id, { type: 'geojson', data: empty });
      const round = { 'line-cap': 'round', 'line-join': 'round' };
      map.addLayer({ id: 'mm-done', type: 'line', source: 'mm-done', layout: round, paint: { 'line-color': '#8a94a6', 'line-width': 4, 'line-opacity': 0.8 } });
      map.addLayer({ id: 'mm-trip-case', type: 'line', source: 'mm-trip', layout: round, paint: { 'line-color': '#0b3d91', 'line-width': 8 } });
      map.addLayer({ id: 'mm-trip', type: 'line', source: 'mm-trip', layout: round, paint: { 'line-color': '#4a90ff', 'line-width': 5 } });
      map.addLayer({ id: 'mm-ahead', type: 'line', source: 'mm-ahead', layout: round, paint: { 'line-color': '#ffd23a', 'line-width': 3.5 } });
      // MODO DIRIGIR: a conversão pedida com a seta (verde, com a ponta) e as outras saídas daquele lado (tracejadas)
      map.addLayer({ id: 'mm-alt', type: 'line', source: 'mm-alt', layout: round, paint: { 'line-color': '#0d5c2a', 'line-width': 4, 'line-opacity': 0.75, 'line-dasharray': [0.6, 1.6] } });
      map.addLayer({ id: 'mm-int-case', type: 'line', source: 'mm-int', layout: round, paint: { 'line-color': '#0a3d1c', 'line-width': 9 } });
      map.addLayer({ id: 'mm-int', type: 'line', source: 'mm-int', layout: round, paint: { 'line-color': '#2fe36b', 'line-width': 5.5 } });
      map.addLayer({ id: 'mm-tip', type: 'fill', source: 'mm-tip', paint: { 'fill-color': '#2fe36b', 'fill-outline-color': '#0a3d1c' } });
      map.addLayer({ id: 'mm-dest', type: 'circle', source: 'mm-dest', paint: { 'circle-radius': 7, 'circle-color': '#e53935', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5 } });
      ready = true; lastVer = null;
    });
  }

  const ll = (x, z) => { const p = world.toLngLat(x, z); return [p.lng, p.lat]; };
  const line = (c) => ({ type: 'FeatureCollection', features: c.length >= 2 ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: c }, properties: {} }] : [] });
  function setRoute(r, pose) {
    const me = ll(pose.x, pose.z), ahead = [me];
    for (let i = 0; i < r.ahead.length; i += 2) ahead.push(ll(r.ahead[i], r.ahead[i + 1]));
    let done = [], rem = [], dest = [];
    const t = r.trip;
    if (t) {
      if (t.xz !== tripXZ) { tripXZ = t.xz; tripLL = []; for (let i = 0; i < t.xz.length; i += 2) tripLL.push(ll(t.xz[i], t.xz[i + 1])); }
      let i = 0; while (i < t.cum.length && t.cum[i] <= t.s) i++;
      done = [...tripLL.slice(0, i), me]; rem = [me, ...tripLL.slice(i)];
      dest = [{ type: 'Feature', geometry: { type: 'Point', coordinates: tripLL[tripLL.length - 1] }, properties: {} }];
    }
    // seta do modo dirigir: o caminho da conversão, com a ponta (triângulo, em metros do mundo) no fim
    const dv = r.drive, it = dv && dv.int, ic = [], tip = [], alts = [];
    if (it && it.length >= 4) {
      for (let i = 0; i < it.length; i += 2) ic.push(ll(it[i], it[i + 1]));
      const n = it.length, x = it[n - 2], z = it[n - 1], k = 2 ** (16.5 - zoom) * 9;   // ponta de tamanho ~constante na tela
      let dx = x - it[n - 4], dz = z - it[n - 3]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      const ring = [ll(x + dx * k * 1.5, z + dz * k * 1.5), ll(x - dz * k, z + dx * k), ll(x + dz * k, z - dx * k)]; ring.push(ring[0]);
      tip.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: {} });
      for (const a of dv.alts || []) { const c = []; for (let i = 0; i < a.length; i += 2) c.push(ll(a[i], a[i + 1])); alts.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: c }, properties: {} }); }
    }
    map.getSource('mm-int').setData(line(ic));
    map.getSource('mm-tip').setData({ type: 'FeatureCollection', features: tip });
    map.getSource('mm-alt').setData({ type: 'FeatureCollection', features: alts });
    map.getSource('mm-ahead').setData(line(ahead));
    map.getSource('mm-trip').setData(line(rem));
    map.getSource('mm-done').setData(line(done));
    map.getSource('mm-dest').setData({ type: 'FeatureCollection', features: dest });
  }

  /** a cada quadro: show = câmera presa a um veículo; pose = trafficSelectedPose(); heading = rumo da câmera (graus,
   *  0 = norte); route = trafficRoute(); label = texto da viagem (quanto falta) ou '' */
  function update(dt, show, pose, heading, route, label) {
    avail = show && !!pose;
    const on = avail && !opt.hidden;
    if (on !== shown) { shown = on; box.classList.toggle('hidden', !on); if (on && map) map.resize(); }
    if (!on) return;
    const center = ll(pose.x, pose.z);
    if (!map) create(center);
    zoom += (opt.zoom - zoom) * (1 - Math.exp(-dt * 10));
    const bearing = opt.north ? 0 : heading, vb = 180 - (pose.yaw * 180) / Math.PI;
    map.jumpTo({ center, zoom, bearing });
    car.style.transform = `rotate(${vb - bearing}deg)`;
    nBtn.style.transform = `rotate(${-bearing}deg)`;
    nBtn.classList.toggle('on', opt.north);
    if (distEl.textContent !== label) distEl.textContent = label;
    if (ready && route && (routeT -= dt) <= 0 && route.ver !== lastVer) { routeT = 1 / ROUTE_HZ; lastVer = route.ver; setRoute(route, pose); }
  }
  // dirigindo (app.js: updateDrive): velocidade, setas e o limite da via nos cantos do minimapa; null esconde
  const dr = el('.mm-drive'), drSp = el('.mm-speed b'), drUnit = el('.mm-speed small'), drLim = el('.mm-limit'), drL = el('.mm-arrow.l'), drR = el('.mm-arrow.r');
  let drKey = null;
  function drive(d) {
    const key = d ? [d.sp, d.unit, d.limit, d.over, d.blink].join('|') : '';
    if (key === drKey) return;   // o DOM só muda quando algo muda
    drKey = key; dr.classList.toggle('hidden', !d);
    if (!d) return;
    drSp.textContent = d.sp; drSp.classList.toggle('over', d.over); drUnit.textContent = d.unit; drLim.textContent = d.limit;
    drL.classList.toggle('on', d.blink < 0); drR.classList.toggle('on', d.blink > 0);
  }
  return { update, drive };
}
