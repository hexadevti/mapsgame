// Sonda de depuração: perfil da malha ao longo das vias que passam perto de um ponto.
//   node --no-warnings tools/validate/probe.mjs lat,lng [raio m] [meia-janela m]
import './env.mjs';
import { loadModel, buildChunk, mercX, mercY, MZ, F } from './tile.mjs';
const [lat, lng] = process.argv[2].split(",").map(Number), R = +(process.argv[3] || 6), WIN = +(process.argv[4] || 8), DS = +(process.argv[5] || 0.5);
const N14 = 2 ** MZ, fx = mercX(lng) * N14, fy = mercY(lat) * N14, tx = Math.floor(fx), ty = Math.floor(fy);
const t = await loadModel(tx, ty), { model, side, S, ext } = t, k = side / ext;
const px = (fx - tx) * side, pz = (fy - ty) * side;
const smooth = (v) => { v = Math.min(1, Math.max(0, v)); return v * v * (3 - 2 * v); };
const tris = [], chunks = new Map();
const ci0 = Math.floor(px / S), cj0 = Math.floor(pz / S);
for (let j = Math.max(0, cj0 - 1); j <= Math.min(F - 1, cj0 + 1); j++) for (let i = Math.max(0, ci0 - 1); i <= Math.min(F - 1, ci0 + 1); i++) {
  if (Math.abs((i + 0.5) * S - px) > S / 2 + 40 || Math.abs((j + 0.5) * S - pz) > S / 2 + 40) continue;
  const c = await buildChunk(t, i, j); chunks.set(j * F + i, c);
  const p = c.rm.p, ix = c.rm.i, pt = c.rm.paint;
  for (let a = 0; a < ix.length; a += 3) { const A = ix[a], B = ix[a + 1], C = ix[a + 2]; if (pt[A] && pt[B] && pt[C]) continue;
    const T = [p[A * 3] + c.ox, p[A * 3 + 1], p[A * 3 + 2] + c.oz, p[B * 3] + c.ox, p[B * 3 + 1], p[B * 3 + 2] + c.oz, p[C * 3] + c.ox, p[C * 3 + 1], p[C * 3 + 2] + c.oz];
    if (Math.min(T[0], T[3], T[6]) > px + 40 || Math.max(T[0], T[3], T[6]) < px - 40 || Math.min(T[2], T[5], T[8]) > pz + 40 || Math.max(T[2], T[5], T[8]) < pz - 40) continue;
    const ny = (T[5] - T[2]) * (T[6] - T[0]) - (T[3] - T[0]) * (T[8] - T[2]); tris.push(T); T.up = ny; }
}
const floors = (x, z) => { const o = []; for (const T of tris) { const d = (T[5] - T[8]) * (T[0] - T[6]) + (T[6] - T[3]) * (T[2] - T[8]); if (Math.abs(d) < 1e-9) continue;
  const a = ((T[5] - T[8]) * (x - T[6]) + (T[6] - T[3]) * (z - T[8])) / d, b = ((T[8] - T[2]) * (x - T[6]) + (T[0] - T[6]) * (z - T[8])) / d, c = 1 - a - b;
  if (a < -1e-3 || b < -1e-3 || c < -1e-3) continue; o.push(+(a * T[1] + b * T[4] + c * T[7]).toFixed(2)); } return [...new Set(o)].sort((u, v) => u - v); };
const gh = (x, z) => { const c = chunks.get(Math.min(F - 1, Math.max(0, Math.floor(z / S))) * F + Math.min(F - 1, Math.max(0, Math.floor(x / S)))); return c ? c.gh(x, z) : NaN; };
console.log(`tile ${tx}/${ty} ponto ${px.toFixed(1)},${pz.toFixed(1)} m; k=${k.toFixed(4)}`);
let li = 0;
for (const ln of model.lines) { li++;
  const P = ln.pts; let best = Infinity, bs = 0, acc = 0; const cum = [0];
  for (let i = 0; i < P.length - 1; i++) { const a = P[i], b = P[i + 1], ax = a[0] * k, az = a[1] * k, dx = b[0] * k - ax, dz = b[1] * k - az, L = Math.hypot(dx, dz), u = Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / (L * L || 1))), d = Math.hypot(px - ax - dx * u, pz - az - dz * u);
    if (d < best) { best = d; bs = acc + u * L; } acc += L; cum.push(acc); }
  if (best > R) continue;
  console.log(`\n#${li} ${ln.p.class}${ln.kind ? '/' + ln.kind : ''} layer=${ln.layer} rank=${ln.st.rank} w=${ln.w?.toFixed?.(1)} g=${ln.g} oneway=${ln.p.oneway} len=${acc.toFixed(0)} dist=${best.toFixed(1)} s=${bs.toFixed(1)} n=${P.length} ends: ${[P[0], P[P.length - 1]].map((q) => `(${(q[0] * k).toFixed(1)},${(q[1] * k).toFixed(1)} lift ${q[2].toFixed(2)} G ${q[4].toFixed(2)})`).join(' ')}`);
  const yOff = 0.22 + ln.st.rank * 0.035;
  for (let s = Math.max(0, bs - WIN); s <= Math.min(acc, bs + WIN); s += DS) { let i = 0; while (i < P.length - 2 && cum[i + 1] < s) i++; const u = (s - cum[i]) / (cum[i + 1] - cum[i] || 1), a = P[i], b = P[i + 1];
    const x = (a[0] + (b[0] - a[0]) * u) * k, z = (a[1] + (b[1] - a[1]) * u) * k, lift = a[2] + (b[2] - a[2]) * u, G = a[4] + (b[4] - a[4]) * u, g = gh(x, z), wA = smooth((Math.abs(lift) - 0.3) / 1.2), ref = g + yOff + lift + wA * (G - g);
    console.log(`  s=${s.toFixed(1).padStart(6)} seg=${i} lift=${lift.toFixed(2)} G=${G.toFixed(2)} g=${g.toFixed(2)} ref=${ref.toFixed(2)} pisos=[${floors(x, z).join(' ')}]`); }
}
process.exit(0);
