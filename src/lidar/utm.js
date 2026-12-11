// UTM fuso 23 Sul sobre o elipsoide GRS80 (SIRGAS 2000 = EPSG:31983), fórmulas de Snyder (USGS PP 1395).
// Erro de milímetros dentro do fuso; SIRGAS 2000 e WGS 84 (OSM) coincidem no nível do centímetro.
const a = 6378137, f = 1 / 298.257222101, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
const k0 = 0.9996, LON0 = -45 * Math.PI / 180, FE = 500000, FN = 10000000;
const DEG = Math.PI / 180;
const e4 = e2 * e2, e6 = e4 * e2;
const M1 = 1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256, M2 = 3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024;
const M3 = 15 * e4 / 256 + 45 * e6 / 1024, M4 = 35 * e6 / 3072;
const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));

/** (lng, lat) em graus -> [E, N] em metros */
export function toUTM(lng, lat) {
  const p = lat * DEG, s = Math.sin(p), c = Math.cos(p), t = Math.tan(p);
  const N = a / Math.sqrt(1 - e2 * s * s), T = t * t, C = ep2 * c * c, A = (lng * DEG - LON0) * c;
  const M = a * (M1 * p - M2 * Math.sin(2 * p) + M3 * Math.sin(4 * p) - M4 * Math.sin(6 * p));
  const A2 = A * A, A3 = A2 * A, A4 = A3 * A, A5 = A4 * A, A6 = A5 * A;
  const x = k0 * N * (A + (1 - T + C) * A3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A5 / 120);
  const y = k0 * (M + N * t * (A2 / 2 + (5 - T + 9 * C + 4 * C * C) * A4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A6 / 720));
  return [FE + x, FN + y];
}

/** [E, N] em metros -> [lng, lat] em graus */
export function fromUTM(E, Nn) {
  const x = E - FE, M = (Nn - FN) / k0, mu = M / (a * M1);
  const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const s = Math.sin(p1), c = Math.cos(p1), t = Math.tan(p1);
  const C1 = ep2 * c * c, T1 = t * t, N1 = a / Math.sqrt(1 - e2 * s * s), R1 = a * (1 - e2) / (1 - e2 * s * s) ** 1.5, D = x / (N1 * k0);
  const D2 = D * D, D3 = D2 * D, D4 = D3 * D, D5 = D4 * D, D6 = D5 * D;
  const lat = p1 - (N1 * t / R1) * (D2 / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D4 / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D6 / 720);
  const lng = LON0 + (D - (1 + 2 * T1 + C1) * D3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D5 / 120) / c;
  return [lng / DEG, lat / DEG];
}

// Web Mercator normalizado [0, 1]
export const mercX = (lng) => (lng + 180) / 360;
export const mercY = (lat) => (1 - Math.log(Math.tan(lat * DEG) + 1 / Math.cos(lat * DEG)) / Math.PI) / 2;
export const lngOf = (mx) => mx * 360 - 180;
export const latOf = (my) => Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) / DEG;
