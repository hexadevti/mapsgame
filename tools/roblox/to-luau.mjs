// Converte tools/roblox/area.json em pedaços de Luau (chunk_N.lua) que chamam o módulo OsmBuilder
// no Roblox Studio. Coordenadas em metros com 1 casa decimal; o módulo converte para studs.
import { readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('.', import.meta.url));
const area = JSON.parse(readFileSync(dir + 'area.json', 'utf8'));
const MAX = Number(process.argv[2] ?? 7000); // caracteres por pedaço

const q = (v) => Math.round(v * 10) / 10;
function simplify(pts, closed, tol = 0.6) {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= tol) out.push([q(p[0]), q(p[1])]);
  }
  if (closed && out.length > 3) {
    const a = out[0], b = out[out.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < tol) out.pop();
  }
  return out;
}
const flat = (pts) => pts.flat().join(',');
const str = (s) => (s ? JSON.stringify(String(s)) : 'nil');
// estilo da fachada: 1 casa, 2 residencial alto, 3 comercial/escritório, 4 galpão, 0 outro
const style = (b) => (/house|detached|terrace|bungalow/.test(b.type) ? 1
  : /apartments|residential|hotel|dormitory/.test(b.type) ? 2
  : /office|commercial|retail|supermarket/.test(b.type) ? 3
  : /industrial|warehouse|garage|shed|service/.test(b.type) ? 4 : 0);

const items = [];
for (const p of area.green) { const s = simplify(p, true); if (s.length >= 3) items.push(['G', `{${flat(s)}}`]); }
for (const p of area.water) { const s = simplify(p, true); if (s.length >= 3) items.push(['W', `{${flat(s)}}`]); }
// recorta as vias no raio do chão (o Overpass devolve a via inteira, mesmo a parte longe)
const LIM = area.radius * 1.12;
const inR = (p) => Math.hypot(p[0], p[1]) <= LIM;
for (const r of area.roads) {
  let run = [];
  const pieces = [];
  r.pts.forEach((p, i) => {
    const prev = r.pts[i - 1], next = r.pts[i + 1];
    if (inR(p) || (prev && inR(prev)) || (next && inR(next))) run.push(p);
    else if (run.length) { pieces.push(run); run = []; }
  });
  if (run.length) pieces.push(run);
  for (const piece of pieces) {
    // ponta fora do raio: corta o segmento onde ele cruza a borda
    const cut = (out, inn) => {
      let lo = 0, hi = 1;
      for (let k = 0; k < 20; k++) {
        const m = (lo + hi) / 2;
        if (inR([inn[0] + (out[0] - inn[0]) * m, inn[1] + (out[1] - inn[1]) * m])) lo = m; else hi = m;
      }
      return [inn[0] + (out[0] - inn[0]) * lo, inn[1] + (out[1] - inn[1]) * lo];
    };
    const pc = piece.slice();
    if (pc.length >= 2 && !inR(pc[0])) pc[0] = cut(pc[0], pc[1]);
    if (pc.length >= 2 && !inR(pc[pc.length - 1])) pc[pc.length - 1] = cut(pc[pc.length - 1], pc[pc.length - 2]);
    const s = simplify(pc, false, 0.8);
    if (s.length >= 2) items.push(['R', `{${r.w},${r.foot ? 1 : 0},{${flat(s)}}}`]);
  }
}
for (const t of area.trees) items.push(['T', `${q(t[0])},${q(t[1])}`]);
for (const b of area.buildings) {
  const s = simplify(b.pts, true);
  if (s.length >= 3) items.push(['B', `{${b.h},${b.minH},${style(b)},${str(b.color)},${str(b.roof)},${b.id % 997},{${flat(s)}}}`]);
}

// bloco inicial: relevo (2 caracteres base64 por amostra, passo de 0,25 m) + áreas verdes/água
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const e = area.elev;
const enc = e.h.map((v) => { const k = Math.max(0, Math.min(4095, Math.round(v * 4))); return B64[k >> 6] + B64[k & 63]; }).join('');
const woods = area.woods.map((p) => `{${flat(simplify(p, true))}}`);
const head = `M.setElevation(${e.x0},${e.z0},${e.step},${e.n},${e.base},"${enc}")
`
  + `M.green({${items.filter((i) => i[0] === 'G').map((i) => i[1]).join(',')}})
`
  + `M.water({${items.filter((i) => i[0] === 'W').map((i) => i[1]).join(',')}})
`
  + `M.spawn()
workspace.OSM_Area:SetAttribute("Woods",game:GetService("HttpService"):JSONEncode({${woods.join(',')}}))
`;
items.splice(0, items.length, ...items.filter((i) => i[0] !== 'G' && i[0] !== 'W'));

for (const f of readdirSync(dir)) if (/^chunk_\d+\.lua$/.test(f)) unlinkSync(dir + f);
const groups = { G: 'green', W: 'water', R: 'roads', T: 'trees', B: 'buildings' };
writeFileSync(`${dir}chunk_0.lua`, `local M=require(game.ServerStorage.OsmBuilder)
M.clear()
${head}return "ok 0"
`);
let n = 0, cur = {}, size = 0;
const flush = () => {
  if (!size) return;
  const body = Object.entries(cur).map(([k, v]) => `M.${groups[k]}({${v.join(',')}})`).join('\n');
  writeFileSync(`${dir}chunk_${++n}.lua`, `local M=require(game.ServerStorage.OsmBuilder)\n${body}\nreturn "ok ${n}"\n`);
  cur = {}; size = 0;
};
for (const [k, v] of items) {
  const val = k === 'T' ? `{${v}}` : v;
  if (size + val.length > MAX) flush();
  (cur[k] ??= []).push(val);
  size += val.length + 1;
}
flush();
console.log(`${items.length} itens em ${n} pedaços`);
