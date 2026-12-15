// Tabela do céu (modelo físico de espalhamento), sem three.js: usada pelo céu físico (layers/atmosphere.js) na
// thread principal para a primeira tabela e, depois, pelo worker do céu (sky-worker.js), para a conta pesada
// (128×48 direções × 24 amostras × 8 passos até o topo) não travar o quadro enquanto o sol anda.

// ------------------------------------------------------------ modelo físico (unidades: metros)
export const R0 = 6360e3, RA = 6460e3, HR = 8000, HM = 1200, HAZE = 6; // HAZE: aerossóis de cidade (névoa leve)
export const BR = [5.802e-6, 13.558e-6, 33.1e-6], BMS = 3.996e-6 * HAZE, BME = 4.4e-6 * HAZE, BO = [0.65e-6, 1.881e-6, 0.085e-6];
const MSK = 1.6, SKY_GAIN = 1.5; // espalhamento múltiplo (aproximado, isotrópico) e exposição do céu
export const LW = 128, LH = 48;     // tabela do céu: azimute × elevação (só acima do horizonte, mais linhas perto dele)
export const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

// profundidade óptica [Rayleigh, Mie, ozônio] de p até o topo na direção s; false se o chão tapa
function depthToTop(px, py, pz, sx, sy, sz, out) {
  const r2 = px * px + py * py + pz * pz, b = px * sx + py * sy + pz * sz;
  if (b < 0 && b * b - (r2 - R0 * R0) > 0) return false;
  const t = -b + Math.sqrt(Math.max(0, b * b - (r2 - RA * RA)));
  out[0] = out[1] = out[2] = 0;
  const n = 8;
  for (let i = 0; i < n; i++) {
    const t0 = t * (i / n) ** 2, t1 = t * ((i + 1) / n) ** 2, tt = (t0 + t1) / 2, ds = t1 - t0;
    const h = Math.hypot(px + sx * tt, py + sy * tt, pz + sz * tt) - R0;
    out[0] += Math.exp(-h / HR) * ds; out[1] += Math.exp(-h / HM) * ds; out[2] += Math.max(0, 1 - Math.abs(h - 25000) / 15000) * ds;
  }
  return true;
}

// tabela do céu para um observador na altitude hc (m) com o sol na direção s; radiância para sol de intensidade 1
export function buildSky(s, hc) {
  const data = new Float32Array(LW * LH * 4);
  if (s.y < -0.34) return { data, eSky: [0, 0, 0], T: [0, 0, 0] }; // noite fechada: nenhuma luz do sol no ar
  const oy = R0 + Math.max(0, hc), ods = [0, 0, 0];
  const eSky = [0, 0, 0]; let wSum = 0;
  const N = 24, dv = 1 / (LH - 1), g = 0.8;
  for (let j = 0; j < LH; j++) {
    const v = j * dv, el = v * v * Math.PI / 2, ce = Math.cos(el), se = Math.sin(el);
    const lo = Math.max(0, v - dv / 2), hi = Math.min(1, v + dv / 2);
    const w = (hi * hi - lo * lo) * Math.PI / 2 * ce * se; // dω·cosθ (por coluna)
    for (let i = 0; i < LW; i++) {
      const az = ((i + 0.5) / LW - 0.5) * 2 * Math.PI;
      const dx = ce * Math.cos(az), dy = se, dz = ce * Math.sin(az);
      const b = oy * dy, tMax = -b + Math.sqrt(b * b - (oy * oy - RA * RA));
      const mu = dx * s.x + dy * s.y + dz * s.z;
      const phR = 3 / (16 * Math.PI) * (1 + mu * mu);
      const phM = 3 / (8 * Math.PI) * (1 - g * g) * (1 + mu * mu) / ((2 + g * g) * Math.pow(1 + g * g - 2 * g * mu, 1.5));
      let vR = 0, vM = 0, vO = 0, L0 = 0, L1 = 0, L2 = 0;
      for (let k = 0; k < N; k++) {
        const t0 = tMax * (k / N) ** 2, t1 = tMax * ((k + 1) / N) ** 2, t = (t0 + t1) / 2, ds = t1 - t0;
        const px = dx * t, py = oy + dy * t, pz = dz * t;
        const h = Math.hypot(px, py, pz) - R0;
        const rR = Math.exp(-h / HR), rM = Math.exp(-h / HM), rO = Math.max(0, 1 - Math.abs(h - 25000) / 15000);
        const aR = vR + rR * ds / 2, aM = vM + rM * ds / 2, aO = vO + rO * ds / 2;
        vR += rR * ds; vM += rM * ds; vO += rO * ds;
        if (!depthToTop(px, py, pz, s.x, s.y, s.z, ods)) continue;
        const dR = aR + ods[0], m = BME * (aM + ods[1]), dO = aO + ods[2];
        // luz que chega direto do sol (com a fase de cada partícula) + luz que já espalhou antes (isotrópica)
        const iso = MSK / (4 * Math.PI), ms = Math.exp(-(BR[1] * ods[0] + BME * ods[1]));
        const scR = rR * phR, scM = BMS * rM * phM, isoR = rR * iso * ms, isoM = BMS * rM * iso * ms;
        L0 += Math.exp(-(BR[0] * dR + m + BO[0] * dO)) * (BR[0] * scR + scM) * ds + Math.exp(-(BR[0] * aR + BME * aM)) * (BR[0] * isoR + isoM) * ds;
        L1 += Math.exp(-(BR[1] * dR + m + BO[1] * dO)) * (BR[1] * scR + scM) * ds + Math.exp(-(BR[1] * aR + BME * aM)) * (BR[1] * isoR + isoM) * ds;
        L2 += Math.exp(-(BR[2] * dR + m + BO[2] * dO)) * (BR[2] * scR + scM) * ds + Math.exp(-(BR[2] * aR + BME * aM)) * (BR[2] * isoR + isoM) * ds;
      }
      const o = (j * LW + i) * 4;
      L0 *= SKY_GAIN; L1 *= SKY_GAIN; L2 *= SKY_GAIN;
      data[o] = L0; data[o + 1] = L1; data[o + 2] = L2; data[o + 3] = 1;
      eSky[0] += L0 * w; eSky[1] += L1 * w; eSky[2] += L2 * w; wSum += w;
    }
  }
  for (let c = 0; c < 3; c++) eSky[c] *= Math.PI / wSum; // irradiância do céu num plano horizontal
  const od = [0, 0, 0];
  const lit = depthToTop(0, oy, 0, s.x, s.y, s.z, od);
  const T = [0, 1, 2].map((c) => (lit ? Math.exp(-(BR[c] * od[0] + BME * od[1] + BO[c] * od[2])) : 0));
  return { data, eSky, T };
}
