// VIAGEM: rotas de carro entre dois pontos do mapa e busca de endereços, em serviços públicos sobre dados do
// OpenStreetMap — OSRM (roteador, servidor de demonstração) e Photon (endereços, feito para busca enquanto se digita).
// Vão nas consultas só as coordenadas dos pontos e o texto digitado na busca. A simulação não anda pela linha da
// rota diretamente: ela procura na própria malha o caminho que a acompanha (sim.js, tripSearch).
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const PHOTON = 'https://photon.komoot.io/';

async function getJSON(url, ms, slow) {
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error('o serviço respondeu ' + r.status);
    return await r.json();
  } catch (e) {
    throw e.name === 'AbortError' ? new Error(slow) : e;
  } finally { clearTimeout(to); }
}

/** a, b = { lng, lat } → [{ coords: [[lng, lat], ...], dist (m), dur (s), name (vias principais) }, ...] — a mais rápida primeiro */
export async function fetchRoutes(a, b, alternatives = true) {
  const f = (v) => v.toFixed(6);
  const j = await getJSON(`${OSRM}${f(a.lng)},${f(a.lat)};${f(b.lng)},${f(b.lat)}?overview=full&geometries=geojson${alternatives ? '&alternatives=3&steps=true' : ''}`, 12000, 'o roteador demorou demais para responder');
  const rs = (j.code === 'Ok' && j.routes ? j.routes : []).filter((r) => r.geometry && r.geometry.coordinates.length >= 2);
  if (!rs.length) throw new Error('não há caminho de carro entre os dois pontos');
  return rs.map((r) => ({ coords: r.geometry.coordinates, dist: r.distance, dur: r.duration, name: (r.legs && r.legs[0] && r.legs[0].summary) || '' }));
}
/** só a rota mais rápida (caminho recalculado no meio da viagem) */
export async function fetchRoute(a, b) { return (await fetchRoutes(a, b, false))[0]; }

// um lugar do Photon → { lng, lat, name (linha de cima), sub (linha de baixo), label (texto do campo) }
function place(f) {
  const p = f.properties || {}, c = f.geometry.coordinates;
  const street = [p.street, p.housenumber].filter(Boolean).join(', ');
  const name = p.name || street || p.city || p.county || p.state || '';
  const rest = [p.name ? street : '', p.district, p.city, p.state, p.country].filter((v, i, l) => v && v !== name && l.indexOf(v) === i);
  return { lng: c[0], lat: c[1], name, sub: rest.join(', '), label: [name, p.city && p.city !== name ? p.city : ''].filter(Boolean).join(', ') };
}
/** busca enquanto se digita, puxando para perto de `near` { lng, lat } */
export async function searchPlaces(q, near) {
  const j = await getJSON(`${PHOTON}api/?q=${encodeURIComponent(q)}&limit=6${near ? `&lat=${near.lat.toFixed(4)}&lon=${near.lng.toFixed(4)}` : ''}`, 8000, 'a busca demorou demais');
  return (j.features || []).filter((f) => f.geometry && f.geometry.type === 'Point').map(place).filter((p) => p.name);
}
/** endereço de um ponto do mapa (ou null) */
export async function reversePlace(ll) {
  const j = await getJSON(`${PHOTON}reverse?lon=${ll.lng.toFixed(6)}&lat=${ll.lat.toFixed(6)}`, 8000, 'a busca demorou demais');
  const f = j.features && j.features[0];
  return f ? place(f).label || null : null;
}
