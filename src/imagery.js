// Endereço das fotos aéreas (usadas só como dado: cores de telhados, árvores e gramados;
// nunca são desenhadas) e fachadas com janelas nos prédios 3D do mapa.

export const SATELLITE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
export const SATELLITE_ATTRIBUTION = 'Imagens: Esri, Maxar, Earthstar Geographics';

// ------------------------------------------------------------------ fachadas
// Cada imagem é um "módulo" de fachada: 1 andar de altura, 2 janelas.
const FACADES = {
  'facade-concrete': { wall: '#c9c3b8', trim: '#b3ac9f', glass: '#4d5b6b', lit: '#6f8296', cols: 2 },
  'facade-brick':    { wall: '#a9644a', trim: '#8e523c', glass: '#3d4855', lit: '#5c6b7c', cols: 2 },
  'facade-glass':    { wall: '#5f7487', trim: '#9fb1c0', glass: '#38506a', lit: '#7f9cb8', cols: 4, curtain: true },
  'facade-white':    { wall: '#e6e2da', trim: '#cfc9be', glass: '#556576', lit: '#7a8ca0', cols: 3 },
  'facade-sand':     { wall: '#d8c59c', trim: '#bfac84', glass: '#4a5766', lit: '#6c7d90', cols: 2 },
};

function facadeImage(f, size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = f.wall;
  g.fillRect(0, 0, size, size);
  if (f.curtain) {
    // pele de vidro com montantes
    g.fillStyle = f.glass;
    g.fillRect(0, 0, size, size);
    const grad = g.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, 'rgba(255,255,255,0.18)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    g.fillStyle = f.trim;
    for (let i = 0; i <= f.cols; i++) g.fillRect(Math.round((i * size) / f.cols) - 1, 0, 2, size);
    g.fillRect(0, size - 6, size, 6); // laje
    return g.getImageData(0, 0, size, size);
  }
  // laje entre andares
  g.fillStyle = f.trim;
  g.fillRect(0, size - 7, size, 7);
  const cw = size / f.cols;
  for (let i = 0; i < f.cols; i++) {
    const x = i * cw + cw * 0.18, w = cw * 0.64, y = size * 0.2, h = size * 0.5;
    g.fillStyle = f.trim;
    g.fillRect(x - 2, y - 2, w + 4, h + 5);
    g.fillStyle = (i % 2) ? f.lit : f.glass;
    g.fillRect(x, y, w, h);
    g.fillStyle = 'rgba(255,255,255,0.15)';
    g.fillRect(x, y, w, h * 0.35);
    g.fillStyle = f.trim;
    g.fillRect(x + w / 2 - 1, y, 2, h); // caixilho
  }
  return g.getImageData(0, 0, size, size);
}

/** Registra as texturas e troca a cor lisa dos prédios por fachadas com janelas. */
export function applyFacades(map, layerId = 'building-3d') {
  if (!map.getLayer(layerId)) return;
  for (const [id, f] of Object.entries(FACADES)) {
    if (!map.hasImage(id)) map.addImage(id, facadeImage(f), { pixelRatio: 2 });
  }
  const h = ['coalesce', ['get', 'render_height'], 0];
  const pick = ['%', ['abs', ['coalesce', ['to-number', ['id']], 0]], 3];
  map.setPaintProperty(layerId, 'fill-extrusion-pattern', [
    'case',
    ['>', h, 60], ['match', pick, 0, 'facade-glass', 1, 'facade-white', 'facade-concrete'],
    ['>', h, 25], ['match', pick, 0, 'facade-concrete', 1, 'facade-white', 'facade-sand'],
    ['match', pick, 0, 'facade-brick', 1, 'facade-sand', 'facade-white'],
  ]);
}
