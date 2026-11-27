// Texturas das placas, desenhadas em canvas (sem arquivos de imagem).
import * as THREE from 'three';

const cache = new Map();

function make(key, draw, w = 128, h = 128) {
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  draw(ctx);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  cache.set(key, tex);
  return tex;
}

export function stopTexture(text) {
  return make(`stop:${text}`, (ctx) => {
    const poly = (r) => {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = Math.PI / 8 + (i * Math.PI) / 4;
        ctx.lineTo(64 + r * Math.cos(a), 64 + r * Math.sin(a));
      }
      ctx.closePath();
    };
    ctx.fillStyle = '#fff'; poly(63); ctx.fill();
    ctx.fillStyle = '#c8102e'; poly(57); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 36px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 64, 66);
  });
}

export function giveWayTexture() {
  return make('giveway', (ctx) => {
    const tri = (inset) => {
      ctx.beginPath();
      ctx.moveTo(4 + inset * 1.7, 10 + inset);
      ctx.lineTo(124 - inset * 1.7, 10 + inset);
      ctx.lineTo(64, 118 - inset * 2);
      ctx.closePath();
    };
    ctx.fillStyle = '#c8102e'; tri(0); ctx.fill();
    ctx.fillStyle = '#fff'; tri(13); ctx.fill();
  });
}

export function speedTexture(value) {
  return make(`speed:${value}`, (ctx) => {
    ctx.fillStyle = '#c8102e';
    ctx.beginPath(); ctx.arc(64, 64, 62, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(64, 64, 48, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#111';
    ctx.font = `bold ${value >= 100 ? 40 : 50}px Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(value), 64, 68);
  });
}

const RED = '#c8102e', BLUE = '#1f4fa3', YELLOW = '#f2c200';

// seta grossa apontando para cima, centrada em (cx, cy), escala k (≈ altura/100)
function arrowUp(ctx, cx, cy, k) {
  ctx.beginPath();
  ctx.moveTo(cx, cy - 46 * k);
  ctx.lineTo(cx + 30 * k, cy - 12 * k);
  ctx.lineTo(cx + 11 * k, cy - 12 * k);
  ctx.lineTo(cx + 11 * k, cy + 44 * k);
  ctx.lineTo(cx - 11 * k, cy + 44 * k);
  ctx.lineTo(cx - 11 * k, cy - 12 * k);
  ctx.lineTo(cx - 30 * k, cy - 12 * k);
  ctx.closePath();
  ctx.fill();
}
// seta de conversão (sobe e vira para dir = +1 direita, -1 esquerda)
function arrowTurn(ctx, dir) {
  ctx.save();
  ctx.translate(64, 64);
  ctx.scale(dir, 1);
  ctx.lineWidth = 13; ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-14, 40); ctx.lineTo(-14, -4); ctx.quadraticCurveTo(-14, -18, 0, -18); ctx.lineTo(14, -18);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(34, -18); ctx.lineTo(12, -38); ctx.lineTo(12, 2); ctx.closePath();
  ctx.fill();
  ctx.restore();
}
// boneco caminhando (pedestre), centrado em (cx, cy), escala k
function walker(ctx, cx, cy, k) {
  ctx.save();
  ctx.translate(cx, cy); ctx.scale(k, k);
  ctx.beginPath(); ctx.arc(2, -34, 8, 0, Math.PI * 2); ctx.fill();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 9;
  ctx.beginPath(); ctx.moveTo(0, -22); ctx.lineTo(-3, 6); ctx.stroke();             // tronco
  ctx.lineWidth = 7;
  ctx.beginPath(); ctx.moveTo(-3, 6); ctx.lineTo(-14, 22); ctx.lineTo(-20, 36); ctx.stroke(); // perna de trás
  ctx.beginPath(); ctx.moveTo(-3, 6); ctx.lineTo(8, 20); ctx.lineTo(18, 34); ctx.stroke();    // perna da frente
  ctx.lineWidth = 6;
  ctx.beginPath(); ctx.moveTo(-1, -16); ctx.lineTo(-14, -2); ctx.stroke();           // braços
  ctx.beginPath(); ctx.moveTo(-1, -16); ctx.lineTo(12, -6); ctx.stroke();
  ctx.restore();
}
// boneco parado (vermelho do semáforo de pedestre)
function stander(ctx, cx, cy, k) {
  ctx.save();
  ctx.translate(cx, cy); ctx.scale(k, k);
  ctx.beginPath(); ctx.arc(0, -36, 8, 0, Math.PI * 2); ctx.fill();
  ctx.fillRect(-11, -26, 22, 32);                                                     // tronco
  ctx.fillRect(-11, 6, 9, 32); ctx.fillRect(2, 6, 9, 32);                             // pernas
  ctx.fillRect(-17, -24, 6, 26); ctx.fillRect(11, -24, 6, 26);                        // braços
  ctx.restore();
}
// disco de placa de regulamentação: borda vermelha e fundo branco
function regDisc(ctx) {
  ctx.fillStyle = RED;
  ctx.beginPath(); ctx.arc(64, 64, 62, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(64, 64, 49, 0, Math.PI * 2); ctx.fill();
}
function slash(ctx) {
  ctx.save();
  ctx.translate(64, 64); ctx.rotate(Math.PI / 4);
  ctx.fillStyle = RED; ctx.fillRect(-7, -50, 14, 100);
  ctx.restore();
}

/** Regulamentação (padrão brasileiro): noparking, noleft, noright, noentry, ahead. */
export function regulatoryTexture(kind) {
  return make(`reg:${kind}`, (ctx) => {
    if (kind === 'noentry') {
      // sentido proibido: disco vermelho com faixa branca
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(64, 64, 63, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = RED; ctx.beginPath(); ctx.arc(64, 64, 59, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillRect(20, 54, 88, 20);
      return;
    }
    if (kind === 'ahead') {
      // sentido obrigatório: disco azul com seta branca
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(64, 64, 63, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = BLUE; ctx.beginPath(); ctx.arc(64, 64, 59, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff'; arrowUp(ctx, 64, 64, 0.95);
      return;
    }
    regDisc(ctx);
    ctx.fillStyle = '#111'; ctx.strokeStyle = '#111';
    if (kind === 'noparking') {
      ctx.font = 'bold 66px Arial, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('E', 64, 68);
    } else arrowTurn(ctx, kind === 'noright' ? 1 : -1);
    slash(ctx);
  });
}

/** Advertência (losango amarelo): pedestrian, bump (lombada), school (área escolar). */
export function warningTexture(kind) {
  return make(`warn:${kind}`, (ctx) => {
    const diamond = (r) => {
      ctx.beginPath(); ctx.moveTo(64, 64 - r); ctx.lineTo(64 + r, 64); ctx.lineTo(64, 64 + r); ctx.lineTo(64 - r, 64); ctx.closePath();
    };
    ctx.fillStyle = '#111'; diamond(63); ctx.fill();
    ctx.fillStyle = YELLOW; diamond(57); ctx.fill();
    ctx.fillStyle = '#111'; ctx.strokeStyle = '#111';
    if (kind === 'pedestrian') {
      ctx.fillRect(30, 90, 68, 5);                     // faixa no chão
      walker(ctx, 64, 50, 0.95);
    } else if (kind === 'bump') {
      ctx.beginPath();
      ctx.moveTo(26, 82); ctx.lineTo(42, 82); ctx.quadraticCurveTo(64, 46, 86, 82); ctx.lineTo(102, 82); ctx.lineTo(102, 88); ctx.lineTo(26, 88);
      ctx.closePath(); ctx.fill();
    } else if (kind === 'school') {
      walker(ctx, 52, 64, 0.75);
      walker(ctx, 78, 70, 0.6);
    }
  });
}

/** Placa de rua: azul, letras brancas, ajustando a fonte ao tamanho do nome. */
export function streetNameTexture(name) {
  return make(`name:${name}`, (ctx) => {
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = BLUE; ctx.fillRect(4, 4, 248, 56);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    // abrevia os tipos de logradouro mais comuns quando o nome é longo
    let text = name;
    if (text.length > 18) text = text.replace(/^Rua /, 'R. ').replace(/^Avenida /, 'Av. ').replace(/^Travessa /, 'Tv. ')
      .replace(/^Alameda /, 'Al. ').replace(/^Praça /, 'Pç. ').replace(/^Estrada /, 'Estr. ').replace(/^Rodovia /, 'Rod. ');
    let size = 34;
    for (; size > 12; size -= 2) {
      ctx.font = `bold ${size}px Arial, sans-serif`;
      if (ctx.measureText(text).width <= 236) break;
    }
    ctx.fillText(text, 128, 34);
  }, 256, 64);
}

/** Lente redonda do semáforo (a cor vem do material). */
export function lensTexture() {
  return make('lens', (ctx) => {
    const g = ctx.createRadialGradient(54, 54, 4, 64, 64, 60);
    g.addColorStop(0, '#fff'); g.addColorStop(0.7, '#e6e6e6'); g.addColorStop(1, '#bdbdbd');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(64, 64, 60, 0, Math.PI * 2); ctx.fill();
  });
}

/** Foco do semáforo de pedestre: 'r' = boneco parado vermelho, 'g' = boneco andando verde. */
export function pedLightTexture(c) {
  return make(`ped:${c}`, (ctx) => {
    ctx.fillStyle = '#0c0c0c'; ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = c === 'r' ? '#ff3a22' : '#3dff7a';
    ctx.strokeStyle = ctx.fillStyle;
    if (c === 'r') stander(ctx, 64, 66, 1.25);
    else walker(ctx, 64, 62, 1.2);
  });
}
