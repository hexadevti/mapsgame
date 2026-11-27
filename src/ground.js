// Relevo "chão nu" a partir dos tiles Terrarium.
//
// Em várias cidades (ex.: São Paulo) o DEM Terrarium é um modelo de SUPERFÍCIE:
// prédios e copas de árvores aparecem como morrinhos de 10–30 m. Para dirigir
// isso é fatal (a rua sobe e desce cada quarteirão). Aqui aplicamos uma
// "abertura morfológica" (mínimo e depois máximo numa janela de ~100 m), que
// remove saliências mais estreitas que a janela e preserva rampas e encostas,
// seguida de um leve desfoque. O MapLibre recebe esses tiles pelo protocolo
// `ground://` e o modo carro amostra exatamente os mesmos dados.

export const TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const SIZE = 256;
const PAD = 16;                 // pixels emprestados dos tiles vizinhos
const OPEN_WIDTH_M = 100;       // largura da janela da abertura
const BLUR_M = 30;              // raio do desfoque
const EQUATOR_PX_M = 40075016.686 / SIZE;

const raw = new Map();      // "z/x/y" -> Promise<Float32Array|null>
const smooth = new Map();   // "z/x/y" -> Promise<Float32Array>

function decode(px) {
  const out = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < out.length; i++) out[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
  return out;
}

function rawTile(z, x, y) {
  const n = 2 ** z;
  if (y < 0 || y >= n) return Promise.resolve(null);
  x = ((x % n) + n) % n;
  const key = `${z}/${x}/${y}`;
  if (!raw.has(key)) {
    const url = TERRARIUM_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y);
    raw.set(key, (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`relevo HTTP ${res.status}`);
      const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      const c = new OffscreenCanvas(SIZE, SIZE);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      return decode(ctx.getImageData(0, 0, SIZE, SIZE).data);
    })().catch((e) => { raw.delete(key); throw e; }));
  }
  return raw.get(key);
}

// mínimo/máximo deslizante separável (janela 2r+1), em linhas ou colunas
function slide(src, dst, w, h, r, useMax, horizontal) {
  const lenA = horizontal ? h : w, lenB = horizontal ? w : h;
  for (let a = 0; a < lenA; a++) {
    for (let b = 0; b < lenB; b++) {
      let v = useMax ? -Infinity : Infinity;
      const b0 = Math.max(0, b - r), b1 = Math.min(lenB - 1, b + r);
      for (let k = b0; k <= b1; k++) {
        const s = horizontal ? src[a * w + k] : src[k * w + a];
        v = useMax ? (s > v ? s : v) : (s < v ? s : v);
      }
      dst[horizontal ? a * w + b : b * w + a] = v;
    }
  }
}

function boxBlur(src, dst, w, h, r, horizontal) {
  const lenA = horizontal ? h : w, lenB = horizontal ? w : h;
  for (let a = 0; a < lenA; a++) {
    for (let b = 0; b < lenB; b++) {
      const b0 = Math.max(0, b - r), b1 = Math.min(lenB - 1, b + r);
      let sum = 0;
      for (let k = b0; k <= b1; k++) sum += horizontal ? src[a * w + k] : src[k * w + a];
      dst[horizontal ? a * w + b : b * w + a] = sum / (b1 - b0 + 1);
    }
  }
}

function tileLatCos(z, y) {
  const n = Math.PI - (2 * Math.PI * (y + 0.5)) / 2 ** z;
  return Math.cos(Math.atan(Math.sinh(n)));
}

async function buildSmooth(z, x, y) {
  const center = await rawTile(z, x, y);
  const pxM = (EQUATOR_PX_M / 2 ** z) * tileLatCos(z, y);
  const rOpen = Math.min(PAD / 2, Math.round(OPEN_WIDTH_M / 2 / pxM));
  if (rOpen < 1) return center; // zoom baixo: prédios já somem na média do pixel
  const rBlur = Math.max(1, Math.min(PAD / 2 - 1, Math.round(BLUR_M / pxM)));

  // mosaico 3x3 recortado com PAD pixels em volta
  const neigh = await Promise.all([-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) =>
    rawTile(z, x + dx, y + dy).catch(() => null))));
  const W = SIZE + 2 * PAD;
  let a = new Float32Array(W * W), b = new Float32Array(W * W);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      const gx = i - PAD, gy = j - PAD;
      const tx = gx < 0 ? 0 : gx >= SIZE ? 2 : 1, ty = gy < 0 ? 0 : gy >= SIZE ? 2 : 1;
      const t = neigh[ty * 3 + tx];
      let v;
      if (t) v = t[(gy - (ty - 1) * SIZE) * SIZE + (gx - (tx - 1) * SIZE)];
      else v = center[Math.min(SIZE - 1, Math.max(0, gy)) * SIZE + Math.min(SIZE - 1, Math.max(0, gx))];
      a[j * W + i] = v;
    }
  }
  // abertura = erosão (min) seguida de dilatação (max)
  slide(a, b, W, W, rOpen, false, true); slide(b, a, W, W, rOpen, false, false);
  slide(a, b, W, W, rOpen, true, true); slide(b, a, W, W, rOpen, true, false);
  // desfoque (2 passadas de caixa ≈ gaussiano)
  for (let p = 0; p < 2; p++) { boxBlur(a, b, W, W, rBlur, true); boxBlur(b, a, W, W, rBlur, false); }

  const out = new Float32Array(SIZE * SIZE);
  for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) out[j * SIZE + i] = a[(j + PAD) * W + i + PAD];
  return out;
}

/** Tile de altitudes suavizado (Float32Array 256x256, metros). */
export function groundTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!smooth.has(key)) {
    smooth.set(key, buildSmooth(z, x, y).catch((e) => { smooth.delete(key); throw e; }));
  }
  return smooth.get(key);
}

async function encodePng(heights) {
  const img = new ImageData(SIZE, SIZE);
  const d = img.data;
  for (let i = 0; i < heights.length; i++) {
    const v = Math.max(0, Math.min(65535.99, heights[i] + 32768));
    const r = Math.floor(v / 256), g = Math.floor(v - r * 256), bl = Math.floor((v - Math.floor(v)) * 256);
    d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = bl; d[i * 4 + 3] = 255;
  }
  const c = new OffscreenCanvas(SIZE, SIZE);
  c.getContext('2d').putImageData(img, 0, 0);
  return (await c.convertToBlob({ type: 'image/png' })).arrayBuffer();
}

/** Registra o protocolo `ground://z/x/y` no MapLibre. */
export function registerGroundProtocol(maplibregl) {
  maplibregl.addProtocol('ground', async (params) => {
    const m = /ground:\/\/(\d+)\/(-?\d+)\/(-?\d+)/.exec(params.url);
    const [z, x, y] = [+m[1], +m[2], +m[3]];
    return { data: await encodePng(await groundTile(z, x, y)) };
  });
}
