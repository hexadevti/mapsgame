/**
 * Variação natural do chão pintado. A textura sai do mapa em cores chapadas (uma cor por área); chão de verdade
 * não é assim: o gramado tem manchas mais secas e mais viçosas (umidade, sol, pisoteio) em várias escalas, e o
 * piso (concreto, asfalto, terra) tem desgaste e sujeira. Aqui o desenho pronto é modulado por ruído de valor em
 * oitavas, ancorado em metros do mundo — contínuo entre blocos e entre níveis de detalhe:
 *  - claridade: manchas de ~70 m, ~18 m e ~4 m, e grão de ~0,7 m (só onde o texel é fino o bastante para ele);
 *  - no verde (2G − R − B alto): além disso o tom puxa para o amarelado seco ou para o verde escuro viçoso;
 *  - piso neutro: metade da amplitude, sem mudar o tom; água: intacta.
 * Oitava mais fina que ~2 texels sai (seria só serrilhado).
 *
 * img = ImageData T×T do bloco; ox, oz = canto do bloco no mundo (m); S = lado do bloco (m).
 */
const h2 = (i, j, s) => { let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(s, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
// ruído de valor suave em [-1, 1]
const vn = (x, z, s) => {
  const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j, su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
  const a = h2(i, j, s), b = h2(i + 1, j, s), c = h2(i, j + 1, s), d = h2(i + 1, j + 1, s);
  return ((a * (1 - su) + b * su) * (1 - sv) + (c * (1 - su) + d * su) * sv) * 2 - 1;
};
// [escala (m), amplitude da claridade, semente]
const OCT = [[70, 0.07, 901], [18, 0.05, 902], [4, 0.04, 903]];
const GRAIN = 0.7, GRAIN_AMP = 0.035;
const DRY = [214, 208, 150], LUSH = [128, 170, 100];

export function groundVariation(img, ox, oz, S) {
  const T = img.width, o = img.data, mpp = S / T;
  const octs = OCT.map(([sc, amp, sd]) => [sc, amp * Math.min(1, Math.max(0, (sc / mpp - 2) / 2)), sd]).filter((q) => q[1] > 0);
  const grain = GRAIN / mpp >= 1.5 ? GRAIN_AMP : 0;
  // manchas suaves (todas de 4 m para cima) numa grade de ~1 m, interpoladas por texel
  const st = Math.max(1, Math.floor(1 / mpp)), G = Math.ceil(T / st) + 1, gm = st * mpp;
  const L = new Float32Array(G * G), D = new Float32Array(G * G);
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
    const wx = ox + i * gm, wz = oz + j * gm;
    let lum = 0;
    for (const [sc, amp, sd] of octs) lum += amp * vn(wx / sc, wz / sc, sd);
    L[j * G + i] = lum;
    D[j * G + i] = vn(wx / 45, wz / 45, 905) + 0.5 * vn(wx / 11, wz / 11, 906);
  }
  for (let j = 0; j < T; j++) {
    const fz = (j + 0.5) / st, gj = Math.min(G - 2, Math.floor(fz)), tz = fz - gj, wz = oz + (j + 0.5) * mpp;
    for (let i = 0; i < T; i++) {
      const p = (j * T + i) * 4;
      if (o[p + 3] === 0) continue;
      const r = o[p], g = o[p + 1], b = o[p + 2];
      if (b > g + 8 && b > r + 25) continue;   // água
      const fx = (i + 0.5) / st, gi = Math.min(G - 2, Math.floor(fx)), tx = fx - gi, k = gj * G + gi;
      const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
      let lum = L[k] * w00 + L[k + 1] * w10 + L[k + G] * w01 + L[k + G + 1] * w11;
      if (grain) lum += grain * (h2(Math.floor((ox + (i + 0.5) * mpp) / GRAIN), Math.floor(wz / GRAIN), 904) * 2 - 1);
      const gw = Math.min(1, Math.max(0, (2 * g - r - b - 10) / 40));   // quanto é verde
      let R = r, Gc = g, B = b;
      if (gw > 0) {
        const t = D[k] * w00 + D[k + 1] * w10 + D[k + G] * w01 + D[k + G + 1] * w11;
        const q = Math.min(1, Math.abs(t) / 1.5) * 0.45 * gw, to = t > 0 ? DRY : LUSH;
        R += (to[0] - R) * q; Gc += (to[1] - Gc) * q; B += (to[2] - B) * q;
      }
      const f = 1 + lum * (0.5 + 0.5 * gw);
      o[p] = R * f; o[p + 1] = Gc * f; o[p + 2] = B * f;   // Uint8ClampedArray: arredonda e limita
    }
  }
}
