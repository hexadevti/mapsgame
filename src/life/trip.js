// VIAGEM: o caminho de carro entre dois pontos do mapa, pedido a um roteador (OSRM, servidor público de demonstração,
// dados do OpenStreetMap). Só as coordenadas dos dois pontos vão na consulta. A simulação não anda por essa linha
// diretamente: ela procura na própria malha o caminho que a acompanha (sim.js, tripSearch).
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';

/** a, b = { lng, lat } → { coords: [[lng, lat], ...], dist (m), dur (s) } */
export async function fetchRoute(a, b) {
  const f = (v) => v.toFixed(6);
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(`${OSRM}${f(a.lng)},${f(a.lat)};${f(b.lng)},${f(b.lat)}?overview=full&geometries=geojson`, { signal: ctl.signal });
    if (!r.ok) throw new Error('roteador respondeu ' + r.status);
    const j = await r.json(), rt = j.routes && j.routes[0];
    if (j.code !== 'Ok' || !rt || rt.geometry.coordinates.length < 2) throw new Error('não há caminho de carro entre os dois pontos');
    return { coords: rt.geometry.coordinates, dist: rt.distance, dur: rt.duration };
  } catch (e) {
    throw e.name === 'AbortError' ? new Error('o roteador demorou demais para responder') : e;
  } finally { clearTimeout(to); }
}
