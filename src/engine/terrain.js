// Relevo dos blocos: amostragem do relevo suavizado (ground.js) e altura na malha do chão.
// Fica fora do worker para o validador (tools/validate) usar exatamente as mesmas contas.
import { softFail } from './chunkstore.js';
import { groundTile } from './ground.js';

export const DEM_MAX = 14;

// relevo: amostra bilinear em pixels globais do zoom dz (centros de pixel em i + 0,5)
export async function demSampler(dz, gx0, gy0, gx1, gy1) {
  const n = 2 ** dz, tiles = new Map();
  const ty0 = Math.max(0, Math.floor(gy0) >> 8), ty1 = Math.min(n - 1, (Math.floor(gy1) + 1) >> 8);
  const tx0 = Math.floor(gx0) >> 8, tx1 = (Math.floor(gx1) + 1) >> 8;
  const jobs = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const wx = ((tx % n) + n) % n;
      jobs.push(groundTile(dz, wx, ty).catch(softFail(null)).then((t) => tiles.set(`${tx}/${ty}`, t)));
    }
  }
  await Promise.all(jobs);
  const maxG = n * 256 - 1;
  const px = (gx, gy) => {
    gy = gy < 0 ? 0 : gy > maxG ? maxG : gy;
    const t = tiles.get(`${gx >> 8}/${gy >> 8}`);
    return t ? t[(gy & 255) * 256 + (gx & 255)] : 0;
  };
  return (gx, gy) => {
    const ix = Math.floor(gx), iy = Math.floor(gy), fx = gx - ix, fy = gy - iy;
    const h = px(ix, iy) * (1 - fx) * (1 - fy) + px(ix + 1, iy) * fx * (1 - fy) + px(ix, iy + 1) * (1 - fx) * fy + px(ix + 1, iy + 1) * fx * fy;
    return h > 0 ? h : 0; // mar: o Terrarium traz o fundo do oceano
  };
}

export async function heightGrid(z, x, y, N) {
  const dz = Math.min(z, DEM_MAX);
  const s = (2 ** dz * 256) / 2 ** z; // pixels do relevo por unidade de tile
  const sample = await demSampler(dz, x * s - 0.5, y * s - 0.5, (x + 1) * s - 0.5, (y + 1) * s - 0.5);
  const H = new Float32Array((N + 1) * (N + 1));
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) H[j * (N + 1) + i] = sample((x + i / N) * s - 0.5, (y + j / N) * s - 0.5);
  }
  return H;
}

/** Altura na malha do chão de um bloco (mesma triangulação da malha): H = grade (N+1)², d = lado da célula em metros. */
export function groundSampler(H, N, d) {
  return (xm, zm) => {
    let u = xm / d, v = zm / d;
    u = u < 0 ? 0 : u > N ? N : u; v = v < 0 ? 0 : v > N ? N : v;
    let i = Math.floor(u), j = Math.floor(v);
    if (i >= N) i = N - 1; if (j >= N) j = N - 1;
    const fx = u - i, fy = v - j, W = N + 1;
    const h00 = H[j * W + i], h10 = H[j * W + i + 1], h01 = H[(j + 1) * W + i], h11 = H[(j + 1) * W + i + 1];
    return fx + fy <= 1 ? h00 + fx * (h10 - h00) + fy * (h01 - h00) : h11 + (1 - fx) * (h01 - h11) + (1 - fy) * (h10 - h11);
  };
}
