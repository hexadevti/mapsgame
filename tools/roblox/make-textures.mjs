// Gera as texturas de fachada (um módulo = 1 janela x 1 andar), fundo transparente.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodePng } from './png.mjs';

const W = 128, H = 128;
const dir = fileURLToPath(new URL('./tex/', import.meta.url));
function make(name, px) {
  const b = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [r, g, bl, a] = px(x / W, y / H);
    b.set([r, g, bl, a], (y * W + x) * 4);
  }
  writeFileSync(dir + name, encodePng(W, H, b));
}
const glass = (u, v) => {
  // vidro escuro com gradiente do céu (mais claro em cima) e um reflexo diagonal
  const refl = Math.max(0, 1 - Math.abs((u + v * 0.6) - 0.75) * 6) * 30;
  return [48 + 40 * (1 - v) + refl, 62 + 44 * (1 - v) + refl, 78 + 46 * (1 - v) + refl];
};
// janela recortada na alvenaria (residencial / concreto)
make('punched.png', (u, v) => {
  const inX = u > 0.2 && u < 0.8, inY = v > 0.18 && v < 0.74;
  if (inX && inY) {
    if (Math.abs(u - 0.5) < 0.012) return [70, 70, 70, 255]; // caixilho
    return [...glass((u - 0.2) / 0.6, (v - 0.18) / 0.56), 255];
  }
  if (inX && v >= 0.74 && v < 0.79) return [235, 232, 225, 200]; // peitoril
  if (u > 0.18 && u < 0.82 && v > 0.16 && v < 0.8) return [40, 40, 40, 110]; // sombra do vão
  return [0, 0, 0, 0];
});
// pele de vidro (escritórios): faixa de vidro com montantes e viga de piso opaca
make('glass.png', (u, v) => {
  if (v > 0.86) return [70, 76, 82, 230]; // viga/spandrel
  if (u < 0.03 || u > 0.97) return [60, 64, 70, 240]; // montante
  return [...glass(u, v / 0.86), 235];
});
console.log('ok', dir);
