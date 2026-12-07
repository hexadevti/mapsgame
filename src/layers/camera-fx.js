// Efeitos de câmera: curva de tons de filme, vinheta e brilho do sol na lente.

import * as THREE from 'three';
import { atmo } from './atmosphere.js';

const tmp = new THREE.Vector3();

function el(css) {
  const d = document.createElement('div');
  d.style.cssText = 'position:fixed;pointer-events:none;z-index:2;' + css;
  return d;
}

export const toneLayer = {
  id: 'tone', group: 'Câmera', name: 'Cores de filme', desc: 'curva de tons suave: altas luzes não estouram, cores mais naturais',
  enable: ({ renderer }) => { renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 1.05; },
  disable: ({ renderer }) => { renderer.toneMapping = THREE.NoToneMapping; renderer.toneMappingExposure = 1; },
};

let vignette = null;
export const vignetteLayer = {
  id: 'vignette', group: 'Câmera', name: 'Vinheta', desc: 'bordas da imagem levemente mais escuras, como numa lente de verdade',
  enable: () => {
    vignette = el('inset:0;background:radial-gradient(ellipse at center, rgba(0,0,0,0) 55%, rgba(10,14,20,0.32) 100%);');
    document.body.appendChild(vignette);
  },
  disable: () => { vignette?.remove(); vignette = null; },
};

// brilho do sol: um halo no sol e reflexos ao longo da linha sol → centro da tela
const GHOSTS = [[0.35, 46, 'rgba(255,220,170,0.16)'], [0.6, 22, 'rgba(170,210,255,0.18)'], [0.95, 70, 'rgba(255,200,150,0.09)'], [1.3, 34, 'rgba(190,255,220,0.12)'], [1.7, 110, 'rgba(255,230,200,0.06)']];
let flare = null;
export const flareLayer = {
  id: 'flare', group: 'Câmera', name: 'Brilho do sol na lente', desc: 'olhando para o sol aparece o brilho e os reflexos na lente',
  enable: () => {
    const root = el('inset:0;opacity:0;transition:opacity 0.25s;');
    const glow = el('width:520px;height:520px;margin:-260px 0 0 -260px;border-radius:50%;background:radial-gradient(circle, rgba(255,250,235,0.85) 0%, rgba(255,230,190,0.35) 12%, rgba(255,210,160,0.08) 40%, rgba(255,200,150,0) 70%);');
    root.appendChild(glow);
    const ghosts = GHOSTS.map(([, r, c]) => {
      const g = el(`width:${r * 2}px;height:${r * 2}px;margin:-${r}px 0 0 -${r}px;border-radius:50%;background:radial-gradient(circle, ${c} 0%, ${c} 60%, rgba(0,0,0,0) 72%);`);
      root.appendChild(g); return g;
    });
    document.body.appendChild(root);
    flare = { root, glow, ghosts, vis: 0 };
  },
  disable: () => { flare?.root.remove(); flare = null; },
  update: (ctx, dt) => {
    const { camera, sunDir, active } = ctx;
    if (!flare) return;
    if (!active()) { flare.root.style.opacity = 0; return; }
    const W = window.innerWidth, H = window.innerHeight;
    camera.getWorldDirection(tmp);
    const facing = tmp.dot(sunDir);
    tmp.copy(camera.position).addScaledVector(sunDir, 1000).project(camera);
    const sx = (tmp.x * 0.5 + 0.5) * W, sy = (-tmp.y * 0.5 + 0.5) * H;
    const onScreen = sunDir.y > -0.01 && facing > 0 && tmp.z < 1 && sx > -200 && sx < W + 200 && sy > -200 && sy < H + 200;
    const want = onScreen ? Math.min(1, Math.max(0, (facing - 0.55) / 0.4)) * (1 - atmo.uOvercast.value) : 0; // céu fechado: sem sol na lente
    flare.vis += (want - flare.vis) * (1 - Math.exp(-dt * 10));
    flare.root.style.opacity = flare.vis.toFixed(3);
    if (flare.vis < 0.01) return;
    flare.glow.style.transform = `translate(${sx}px,${sy}px)`;
    const cx = W / 2, cy = H / 2;
    GHOSTS.forEach(([k], i) => {
      flare.ghosts[i].style.transform = `translate(${sx + (cx - sx) * k * 1.2}px,${sy + (cy - sy) * k * 1.2}px)`;
    });
  },
};
