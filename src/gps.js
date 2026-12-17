// GPS DO PAINEL: a tela de navegação de dentro do veículo (câmera C) mostra o mapa de verdade. É um terceiro
// MapLibre, fora da tela e sem interação, no ângulo de um GPS de carro (inclinado, a frente para cima, o veículo
// embaixo, mais longe quanto mais rápido), com a rota por cima. O cockpit copia o quadro dele para a textura da
// tela (drawImage: por isso preserveDrawingBuffer). Só é criado na primeira vez que uma tela pede, e só redesenha
// quando é movido (o cockpit chama ~4×/s).

export const GPS_W = 512, GPS_H = 276;

export function initGps({ world }) {
  let map = null, ready = false, lastVer = null, tripXZ = null, tripLL = null;
  const ll = (x, z) => { const p = world.toLngLat(x, z); return [p.lng, p.lat]; };
  const line = (c) => ({ type: 'FeatureCollection', features: c.length >= 2 ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: c }, properties: {} }] : [] });

  function create(center) {
    const box = document.body.appendChild(document.createElement('div'));
    Object.assign(box.style, { position: 'fixed', left: '-10000px', top: '0', width: GPS_W + 'px', height: GPS_H + 'px', pointerEvents: 'none' });
    map = new maplibregl.Map({
      container: box, style: 'https://tiles.openfreemap.org/styles/liberty', center, zoom: 17, pitch: 52,
      interactive: false, attributionControl: false, fadeDuration: 0, pixelRatio: 1,
      canvasContextAttributes: { preserveDrawingBuffer: true }, preserveDrawingBuffer: true,
    });
    map.on('styleimagemissing', (e) => { if (!map.hasImage(e.id)) map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) }); });
    map.on('load', () => {
      for (const l of map.getStyle().layers) if (l.type === 'fill-extrusion') map.setLayoutProperty(l.id, 'visibility', 'none');
      const empty = { type: 'FeatureCollection', features: [] }, round = { 'line-cap': 'round', 'line-join': 'round' };
      for (const id of ['g-trip', 'g-ahead', 'g-dest']) map.addSource(id, { type: 'geojson', data: empty });
      map.addLayer({ id: 'g-trip-case', type: 'line', source: 'g-trip', layout: round, paint: { 'line-color': '#0b3d91', 'line-width': 11 } });
      map.addLayer({ id: 'g-trip', type: 'line', source: 'g-trip', layout: round, paint: { 'line-color': '#4a90ff', 'line-width': 7 } });
      map.addLayer({ id: 'g-ahead', type: 'line', source: 'g-ahead', layout: round, paint: { 'line-color': '#ffd23a', 'line-width': 4, 'line-opacity': 0.85 } });
      map.addLayer({ id: 'g-dest', type: 'circle', source: 'g-dest', paint: { 'circle-radius': 8, 'circle-color': '#e53935', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
      ready = true; lastVer = null;
    });
  }
  function setRoute(r, pose) {
    const me = ll(pose.x, pose.z), ahead = [me];
    for (let i = 0; i < r.ahead.length; i += 2) ahead.push(ll(r.ahead[i], r.ahead[i + 1]));
    let rem = [], dest = [];
    const t = r.trip;
    if (t) {
      if (t.xz !== tripXZ) { tripXZ = t.xz; tripLL = []; for (let i = 0; i < t.xz.length; i += 2) tripLL.push(ll(t.xz[i], t.xz[i + 1])); }
      let i = 0; while (i < t.cum.length && t.cum[i] <= t.s) i++;
      rem = [me, ...tripLL.slice(i)];
      dest = [{ type: 'Feature', geometry: { type: 'Point', coordinates: tripLL[tripLL.length - 1] }, properties: {} }];
    }
    map.getSource('g-ahead').setData(line(t ? [] : ahead));   // com viagem, a rota dela; sem, o caminho que o motorista vai fazer
    map.getSource('g-trip').setData(line(rem));
    map.getSource('g-dest').setData({ type: 'FeatureCollection', features: dest });
  }

  /** pose (x, z, yaw, kmh); bearing em graus (0 = norte); route = trafficRoute() ou null; devolve o canvas do mapa
   *  (já carregado) ou null. carY: altura do veículo na imagem, de 0 (topo) a 1 */
  function frame(pose, bearing, route, carY) {
    const center = ll(pose.x, pose.z);
    if (!map) { create(center); return null; }
    const kmh = Math.abs(pose.kmh || 0), zoom = 17.4 - Math.min(1.6, kmh / 50);   // mais rápido, vê mais longe
    map.jumpTo({ center, zoom, bearing, pitch: 52, padding: { top: Math.max(0, (carY - 0.5) * 2 * GPS_H), bottom: 0, left: 0, right: 0 } });
    if (ready && route && route.ver !== lastVer) { lastVer = route.ver; setRoute(route, pose); }
    return ready ? map.getCanvas() : null;
  }
  return { frame };
}
