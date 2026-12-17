// INTERIOR DO VEÍCULO (câmera C): o olho no banco do motorista de cada tipo e, por cima do mundo, um interior low-poly
// — volante que gira com as rodas da frente, os braços do motorista (IK de dois ossos até as mãos no aro), painel
// com conta-giros e velocímetro iluminados, setas que piscam no ritmo das lâmpadas de fora, luzes-espia, tela
// central com mapa e relógio, colunas, teto, portas e bancos.
//
// Desenho: uma cena à parte, montada nas coordenadas do modelo do veículo (+x = ESQUERDA do carro, +z frente, y do
// chão), desenhada depois do mundo com o depth limpo (nada do mundo atravessa o painel). A câmera dela é a do mundo
// trazida para o referencial do carro: M⁻¹ · câmera. O lado do motorista troca nos países de mão inglesa (left).
import * as THREE from 'three';

const D2R = Math.PI / 180, clamp = (x, a, b) => Math.min(b, Math.max(a, x)), fract = (x) => x - Math.floor(x);

// x: meio do banco (para o lado do motorista); y, z: olho. belt: base das janelas e do para-brisa; hw / hwt: meia
// largura por dentro na altura da janela / do teto; H: teto; wt: topo do para-brisa; zf / zt: base / topo do
// para-brisa; zr: fundo da cabine. eng: z do motor (o som). sp: fundo do velocímetro (km/h); tach / rl: fundo do
// conta-giros e início da faixa vermelha (×1000 rpm). Medidas tiradas das carrocerias de life.js (GEO). kp: carreta
// (o cavalo é desenhado a partir do pino de engate, kp à frente do centro, com o rumo dele).
const SEATS = {
  hatch:   { x: 0.36, y: 1.18, z: 0.05, belt: 0.88, hw: 0.78, hwt: 0.62, H: 1.46, wt: 1.44, zf: 1.0, zt: 0.45, zr: -1.75, eng: 1.4, sp: 220, tach: 8, rl: 6.2, rear: 1, kind: 'car' },
  sedan:   { x: 0.39, y: 1.13, z: 0.1, belt: 0.86, hw: 0.81, hwt: 0.65, H: 1.41, wt: 1.39, zf: 1.1, zt: 0.5, zr: -1.25, eng: 1.6, sp: 240, tach: 8, rl: 6, rear: 1, kind: 'car' },
  suv:     { x: 0.43, y: 1.4, z: 0.3, belt: 1.0, hw: 0.85, hwt: 0.7, H: 1.68, wt: 1.66, zf: 1.2, zt: 0.7, zr: -2.1, eng: 1.7, sp: 220, tach: 7, rl: 5.5, rear: 1, kind: 'car' },
  pickup:  { x: 0.45, y: 1.46, z: 0.5, belt: 1.02, hw: 0.87, hwt: 0.72, H: 1.74, wt: 1.72, zf: 1.35, zt: 0.9, zr: -0.8, eng: 1.9, sp: 200, tach: 5, rl: 4, wall: 1, kind: 'car' },
  van:     { x: 0.47, y: 1.75, z: 1.4, belt: 1.05, hw: 0.9, hwt: 0.84, H: 2.07, wt: 2.05, zf: 2.36, zt: 1.77, zr: 0.35, eng: 2.6, sp: 180, tach: 5, rl: 4, wall: 2, kind: 'car' },
  bus:     { x: 0.66, y: 2.15, z: 5.0, belt: 1.38, hw: 1.2, hwt: 1.15, H: 2.95, wt: 2.62, zf: 5.97, zt: 5.93, zr: -5.8, eng: -5.2, sp: 120, tach: 3, rl: 2.3, kind: 'bus' },
  truck:   { x: 0.6, y: 2.55, z: 2.85, belt: 2.0, hw: 1.1, hwt: 1.04, H: 3.15, wt: 2.85, zf: 3.76, zt: 3.5, zr: 1.85, eng: 3.0, sp: 120, tach: 3, rl: 2.5, wall: 1, kind: 'truck' },
  semi:    { kp: 3.15, x: 0.6, y: 2.55, z: 6.75, belt: 2.0, hw: 1.2, hwt: 1.12, H: 3.2, wt: 2.85, zf: 7.73, zt: 7.45, zr: 5.3, eng: 6.9, sp: 120, tach: 3, rl: 2.1, wall: 2, kind: 'truck' },
  moto:    { x: 0, y: 1.57, z: 0.1, eng: 0.25, sp: 220, tach: 13, rl: 11, kind: 'moto' },
  motobox: { x: 0, y: 1.57, z: 0.1, eng: 0.25, sp: 160, tach: 10, rl: 8.5, kind: 'moto' },
};
const seatOf = (ty) => SEATS[ty] || SEATS.hatch;
/** o olho no banco do motorista (coordenadas do modelo), o olhar inicial (pitch, °) e se é moto */
export function cockpitSeat(ty, left) {
  const s = seatOf(ty), moto = s.kind === 'moto';
  return { x: moto ? 0 : (left ? -s.x : s.x), y: s.y, z: s.z, pitch: moto ? -15 : s.kind === 'car' ? -8 : -12, moto };
}

// ---------------------------------------------------------------- materiais
const MATS = new Map();
const mat = (c) => { let m = MATS.get(c); if (!m) MATS.set(c, (m = new THREE.MeshLambertMaterial({ color: c, flatShading: true }))); return m; };
const DASH = '#25272b', DASHTOP = '#1b1c1f', TRIM = '#3b3e44', LINER = '#b9b3a7', PILLAR = '#9d978b', FABRIC = '#45484e', SEATC = '#2c2e33',
  CHROME = '#a7adb5', BLACK = '#0d0e10', FLOOR = '#1e1f22', HVYWALL = '#c5c2b8', BUSSEAT = '#2f4a7a', POLE = '#e2b51c';
const SKIN = ['#f1c7a5', '#e0ac85', '#c68863', '#a66a45', '#7d4b2e', '#5a3420'];
const SLEEVE = ['#1d2b44', '#e9e9e4', '#5b6168', '#2f5a3c', '#7a1f2d', '#c9b48a', '#111214', '#3e6fb0', '#d4611c'];
const GLOW_OFF = 0.13;

function canvasTex(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return { c, g: c.getContext('2d'), t };
}
// mostrador: 240° de varredura, zero embaixo à esquerda; f = fração do fundo de escala
function dialTex(max, major, minorN, red, label) {
  const { g, t } = canvasTex(256, 256), R = 124, C = 128;
  const P = (f, r) => { const a = (120 - 240 * f) * D2R; return [C - Math.sin(a) * r, C - Math.cos(a) * r]; };
  const bg = g.createRadialGradient(C, C * 0.8, 10, C, C, R + 4); bg.addColorStop(0, '#1a1d22'); bg.addColorStop(0.75, '#0b0d10'); bg.addColorStop(1, '#030405');
  g.fillStyle = bg; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#2a2e35'; g.lineWidth = 2; g.beginPath(); g.arc(C, C, R - 2, 0, 2 * Math.PI); g.stroke();   // aro interno
  if (red < 1) {
    g.strokeStyle = '#d8231b'; g.lineWidth = 9; g.beginPath();
    for (let i = 0; i <= 24; i++) { const [x, y] = P(red + ((1 - red) * i) / 24, R - 13); i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.stroke();
  }
  const nMaj = Math.round(max / major), n = nMaj * minorN;
  // números só onde cabem: o arco entre dois maiores (no raio dos números) contra a largura do maior número
  const fs = nMaj > 9 ? 21 : 25, wNum = String(max).length * fs * 0.62, arc = ((R - 50) * (240 * D2R)) / nMaj;
  const every = Math.max(1, Math.ceil((wNum * 1.25) / arc));
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `bold ${fs}px sans-serif`; g.lineCap = 'butt';
  for (let i = 0; i <= n; i++) {
    const f = i / n, maj = i % minorN === 0, [x0, y0] = P(f, R - (maj ? 30 : 18)), [x1, y1] = P(f, R - 6);
    g.strokeStyle = g.fillStyle = f > red + 1e-6 ? '#ff5444' : '#f4f2ea'; g.lineWidth = maj ? 6 : 3;
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    if (maj && (i / minorN) % every === 0) { const [x, y] = P(f, R - 50); g.fillText(String(Math.round((i / minorN) * major)), x, y); }
  }
  g.fillStyle = '#9aa3ad'; g.font = '600 17px sans-serif'; g.fillText(label, C, C + 62);
  return t;
}

// ---------------------------------------------------------------- montagem de um interior (uma vez por tipo e lado)
const UPY = new THREE.Vector3(0, 1, 0);
function build(ty, left, ms) {   // ms: o vidro do retrovisor do modelo de fora (vehicleMirror), se houver
  const s = seatOf(ty), moto = s.kind === 'moto', heavy = s.kind === 'bus' || s.kind === 'truck', sx = left ? -1 : 1;
  const root = new THREE.Group(), glows = [], o = { s, moto, heavy, root, glows, spin: 0, spd: 0, rpm: 0, lcdKey: '', scrT: 0, sid: -1, t0: 0 };
  const put = (geo, m, x, y, z, par = root) => { const k = new THREE.Mesh(geo, m); k.position.set(x, y, z); par.add(k); return k; };
  const box = (w, h, d, col, x, y, z, par) => put(new THREE.BoxGeometry(w, h, d), mat(col), x, y, z, par);
  // aceso: base = fração do brilho de dia (1 = sempre aceso); nt = o quanto acende à noite (luz de fundo)
  const glow = (col, base = 1, nt = 0) => { const m = new THREE.MeshBasicMaterial({ color: col, toneMapped: false }); m.userData = { c: new THREE.Color(col), base, nt }; glows.push(m); return m; };
  const up = new THREE.Vector3(0, 1, 0), tv = new THREE.Vector3();
  const beam = (a, b, w, d, col, par = root) => {   // caixa de a até b (coluna, montante, haste)
    tv.subVectors(b, a); const k = put(new THREE.BoxGeometry(w, tv.length(), d), mat(col), (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, par);
    k.quaternion.setFromUnitVectors(up, tv.normalize()); return k;
  };
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  // grupo virado para o motorista: x local = direita dele, y para cima (inclinado de `tilt` para longe), z para o olho
  const facing = (x, y, z, tilt, par = root) => { const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.set(tilt, Math.PI, 0); par.add(g); return g; };
  const ex = sx * s.x, ey = s.y, ez = s.z;
  // espelho: moldura e vidro virados para que o raio do olho, refletido, saia na direção R (modelo: para trás e um
  // pouco para fora / para baixo; nos de fora, a lateral do próprio veículo aparece na borda de dentro, como se regula) — a normal é a bissetriz entre a volta ao olho e R. O vidro mostra um alvo de
  // render (Cockpit.mirrors) com o u invertido, porque a câmera do reflexo o vê por trás.
  const mirrors = o.mirrors = [];
  // frame: moldura própria (null: o vidro vai dentro da carcaça do modelo de fora, que o mundo já desenha; aí o
  // vidro só gira até `cap` dentro dela); inner: o retrovisor de dentro (o reflexo leva o interior junto)
  // base: a normal de onde o vidro parte (a da carcaça); cap: o quanto ele pode se afastar dela
  const mirror = (c, w, h, R, px, { frame = '#1d1e21', inner = false, cap = Math.PI, base = V(0, 0, -1) } = {}) => {
    const I = new THREE.Vector3().subVectors(c, V(ex, ey, ez)).normalize(), n = R.clone().normalize().sub(I).normalize();
    const back = base.clone().normalize(), dev = n.angleTo(back);
    if (dev > cap) { const ax = new THREE.Vector3().crossVectors(back, n).normalize(); n.copy(back).applyAxisAngle(ax, cap); }
    const yv = V(0, 1, 0).addScaledVector(n, -n.y).normalize(), xv = new THREE.Vector3().crossVectors(yv, n);
    const g = new THREE.Group(); g.position.copy(c); g.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xv, yv, n)); root.add(g);
    if (frame) box(w + 0.026, h + 0.026, 0.045, frame, 0, 0, -0.024, g);
    const rt = new THREE.WebGLRenderTarget(px, Math.max(16, Math.round((px * h) / w)), { type: THREE.HalfFloatType });
    const geo = new THREE.PlaneGeometry(w, h), uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
    const glass = put(geo, new THREE.MeshBasicMaterial({ map: rt.texture, color: new THREE.Color(0.8, 0.82, 0.84) }), 0, 0, 0.0005, g);
    mirrors.push({ glass, w, h, rt, inner }); return g;
  };

  // ---------- painel de instrumentos: conta-giros e velocímetro, LCD no meio, setas e luzes-espia
  const cluster = (par, w, h, r, two) => {
    put(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: '#08090b' }), 0, 0, -0.002, par);
    const dial = (x, tex, max) => {
      put(new THREE.CircleGeometry(r, 24), Object.assign(glow('#ffffff'), { map: tex }), x, 0, 0, par);
      const ring = put(new THREE.TorusGeometry(r + 0.003, 0.0035, 4, 20), mat(CHROME), x, 0, 0.002, par); ring.rotation.z = Math.PI / 20;
      const pv = new THREE.Group(); pv.position.set(x, 0, 0.004); par.add(pv);
      put(new THREE.BoxGeometry(0.0045, r * 0.86, 0.002), glow('#ff4a1c'), 0, r * 0.36, 0, pv);
      put(new THREE.CylinderGeometry(0.008, 0.008, 0.006, 8), mat(BLACK), 0, 0, 0.003, pv).rotation.x = Math.PI / 2;
      pv.rotation.z = 120 * D2R; pv.userData.max = max; return pv;
    };
    const res = {};
    if (two) {
      res.rpm = dial(-w * 0.27, dialTex(s.tach, 1, 4, s.rl / s.tach, '×1000 rpm'), s.tach);
      res.spd = dial(w * 0.27, dialTex(s.sp, s.sp > 150 ? 20 : 10, 2, 1, 'km/h'), s.sp);
      const lcd = canvasTex(128, 160); res.lcd = lcd;
      put(new THREE.PlaneGeometry(w * 0.2, h * 0.62), Object.assign(glow('#ffffff'), { map: lcd.t }), 0, -h * 0.06, 0.001, par);
    } else {   // moto: um mostrador (giro) e o LCD ao lado com a velocidade
      res.rpm = dial(-w * 0.18, dialTex(s.tach, 1, 2, s.rl / s.tach, '×1000 rpm'), s.tach);
      const lcd = canvasTex(128, 160); res.lcd = lcd;
      put(new THREE.PlaneGeometry(w * 0.34, h * 0.7), Object.assign(glow('#ffffff'), { map: lcd.t }), w * 0.26, 0, 0.001, par);
    }
    const arrow = (dir) => {   // seta verde
      const a = new THREE.Shape(), u = 0.0115, d = dir;
      a.moveTo(d * u, 0); a.lineTo(0, u * 0.75); a.lineTo(0, u * 0.32); a.lineTo(-d * u * 0.9, u * 0.32); a.lineTo(-d * u * 0.9, -u * 0.32); a.lineTo(0, -u * 0.32); a.lineTo(0, -u * 0.75);
      return put(new THREE.ShapeGeometry(a), glow('#35ff4a', GLOW_OFF), 0, 0, 0.002, par);
    };
    res.L = arrow(-1); res.R = arrow(1);
    res.L.position.set(-w * (two ? 0.06 : 0.42), h * 0.4, 0.002); res.R.position.set(w * (two ? 0.06 : 0.12), h * 0.4, 0.002);
    // farol (verde), alto (azul na moto) e a fileira de luzes-espia que acendem no "check" ao entrar
    res.head = put(new THREE.CircleGeometry(0.0065, 8), glow(moto ? '#3a7bff' : '#35ff4a', GLOW_OFF), two ? 0 : -w * 0.15, h * 0.4, 0.002, par);
    res.warn = ['#ff2a1a', '#ff2a1a', '#ffae1a', '#ffae1a', '#ff2a1a', '#ffae1a'].map((c, i, A) =>
      put(new THREE.PlaneGeometry(0.0105, 0.0085), glow(c, 0.05), (i - (A.length - 1) / 2) * 0.017 + (two ? 0 : -w * 0.15), -h * 0.41, 0.002, par));
    return res;
  };

  if (moto) {   // moto: sem cabine (o piloto de fora já está no mundo); só o painel sobre o guidão
    const pod = facing(0, 1.18, 0.55, 35 * D2R);
    box(0.24, 0.12, 0.05, BLACK, 0, 0, -0.03, pod);
    box(0.25, 0.015, 0.07, BLACK, 0, 0.066, -0.02, pod);   // viseira
    o.cl = cluster(pod, 0.22, 0.1, 0.045, false);
    if (ms) for (const k of [-1, 1]) mirror(V(k * ms.x, ms.y, ms.z), 2 * ms.hw, 2 * ms.hh, V(k * 0.08, -0.03, -1), 160, { frame: null, cap: 25 * D2R });   // nos espelhos do guidão
    return o;
  }

  const top = Math.max(s.belt + 0.06, ey - 0.33), z0 = ez + (heavy ? 0.7 : 0.62), bot = top - (heavy ? 0.55 : 0.42), hw = s.hw;
  // ---------- painel (perfil extrudado de porta a porta)
  {
    const pts = [[z0, top - 0.04], [z0 + 0.05, top], [s.zf - 0.01, Math.max(s.belt + 0.005, top - (s.zf - z0) * 0.1)], [s.zf - 0.01, bot], [z0 + 0.2, bot], [z0, top - 0.2]];
    const sh = new THREE.Shape(); pts.forEach(([u, v], i) => (i ? sh.lineTo(u, v) : sh.moveTo(u, v)));
    const g = new THREE.ExtrudeGeometry(sh, { depth: 2 * hw, bevelEnabled: false }); g.rotateY(-Math.PI / 2); g.translate(hw, 0, 0);
    put(g, mat(DASH), 0, 0, 0);
    box(2 * hw - 0.02, 0.012, 0.035, TRIM, 0, top - 0.07, z0 - 0.005);   // friso
    box(2 * hw, 0.3, 0.06, DASHTOP, 0, bot - 0.12, z0 + 0.32);            // parte de baixo (joelhos)
  }
  // ---------- capelinha e painel de instrumentos
  const cw = heavy ? 0.46 : 0.4, ch = heavy ? 0.16 : 0.14, cy = top + (heavy ? 0.02 : -0.005);
  box(cw + 0.05, ch + 0.05, 0.16, DASHTOP, ex, cy, z0 + 0.06);
  box(cw + 0.07, 0.018, 0.12, DASHTOP, ex, cy + ch / 2 + 0.03, z0 - 0.02).rotation.x = -8 * D2R;   // viseira
  // o quadro fica à frente da capelinha (com a inclinação de 12°, o topo vai para dentro: por isso 5 cm), num nicho:
  // a viseira por cima, as abas dos lados e o lábio de baixo
  const cz = z0 - 0.05;
  for (const k of [-1, 1]) box(0.025, ch + 0.06, 0.08, DASHTOP, ex + k * (cw / 2 + 0.024), cy, cz + 0.02);
  box(cw + 0.07, 0.02, 0.07, DASHTOP, ex, cy - ch / 2 - 0.02, cz + 0.02);
  const clG = facing(ex, cy, cz, 12 * D2R);
  o.cl = cluster(clG, cw, ch, heavy ? 0.06 : 0.055, true);

  // ---------- volante, coluna e alavanca da seta
  const wr = heavy ? 0.25 : 0.185, rimR = heavy ? 0.02 : 0.019, tilt = (heavy ? 55 : 24) * D2R;
  const mount = facing(ex, ey - (heavy ? 0.4 : 0.3), ez + (heavy ? 0.48 : 0.5), tilt);
  const spin = new THREE.Group(); mount.add(spin);
  put(new THREE.TorusGeometry(wr, rimR, 6, 20), mat('#16171a'), 0, 0, 0, spin);
  const hub = put(new THREE.CylinderGeometry(heavy ? 0.07 : 0.06, heavy ? 0.075 : 0.065, 0.05, 8), mat('#1d1e21'), 0, 0, 0.005, spin); hub.rotation.x = Math.PI / 2;
  put(new THREE.CircleGeometry(0.014, 8), mat(CHROME), 0, 0, 0.032, spin);   // emblema
  for (const a of [0, 180, -90]) {   // raios: os dois de lado e o de baixo (nada em cima, que tapa o painel)
    const sp = put(new THREE.BoxGeometry(wr - 0.05, 0.035, 0.014), mat('#1d1e21'), Math.cos(a * D2R) * (wr / 2 + 0.02), Math.sin(a * D2R) * (wr / 2 + 0.02), 0, spin);
    sp.rotation.z = a * D2R;
  }
  for (const x of [-1, 1]) for (const k of [0, 1]) {   // botões dos raios, com luz de fundo à noite
    put(new THREE.BoxGeometry(0.012, 0.009, 0.004), glow('#cfe3ff', 0.05, 1), x * (0.085 + k * 0.016), 0.006, 0.01, spin);
  }
  const col = put(new THREE.CylinderGeometry(0.035, 0.05, 0.36, 6), mat('#1a1b1e'), 0, 0, -0.2, mount); col.rotation.x = Math.PI / 2;
  const lever = new THREE.Group(); lever.position.set(-0.06, -0.02, -0.08); mount.add(lever);   // à esquerda da coluna (sobe: direita)
  put(new THREE.BoxGeometry(0.13, 0.014, 0.016), mat('#202124'), -0.065, 0, 0, lever);
  put(new THREE.BoxGeometry(0.02, 0.018, 0.02), mat(TRIM), -0.13, 0, 0, lever);
  const wiper = new THREE.Group(); wiper.position.set(0.06, -0.02, -0.08); mount.add(wiper);
  put(new THREE.BoxGeometry(0.12, 0.014, 0.016), mat('#202124'), 0.06, 0, 0, wiper);
  Object.assign(o, { mount, spinG: spin, lever, wr, ratio: heavy ? 20 : 15, maxSpin: heavy ? 2 * Math.PI * 1.6 : 2 * Math.PI * 1.35 });

  // ---------- braços (ombro → cotovelo → mão no aro, 10 e 2 horas)
  const armL = heavy ? [0.33, 0.31] : [0.32, 0.3];
  const mkArm = (side) => {   // side: +1 braço direito do motorista, −1 esquerdo (x local do volante)
    const sl = mat('#000'), sk = mat('#000');
    const upper = put(new THREE.CylinderGeometry(0.052, 0.046, 1, 6), sl, 0, 0, 0), fore = put(new THREE.CylinderGeometry(0.044, 0.036, 1, 6), sl, 0, 0, 0);
    const cuff = put(new THREE.CylinderGeometry(0.035, 0.034, 1, 6), sk, 0, 0, 0);
    // mão no referencial do ponto do aro: x = tangente, y = para fora do volante, z = para o motorista; o aro passa
    // pela origem ao longo de x. Palma por fora do aro, os quatro dedos dão a volta por trás (três falanges cada) e
    // terminam por dentro; o polegar deita na face da frente apontando para o centro. t: lado do indicador/polegar
    // (o que fica para o 12 horas: +x na mão esquerda, −x na direita)
    const hand = new THREE.Group(); root.add(hand);
    const t = -side, Rf = rimR + 0.0095, seg = (x, th, w, len, th2 = 0.017) => { const k = put(new THREE.BoxGeometry(w, th2, len), sk, x, Rf * Math.cos(th), Rf * Math.sin(th), hand); k.rotation.x = th; return k; };
    put(new THREE.BoxGeometry(0.084, 0.026, 0.088), sk, -t * 0.002, Rf + 0.004, 0.046, hand);              // palma / dorso
    [[0.029, 0.019, 1], [0.009, 0.019, 1.04], [-0.011, 0.018, 0.97], [-0.029, 0.016, 0.82]].forEach(([x, w, L]) => {   // indicador → mínimo
      seg(t * x, -22 * D2R, w, 0.03 * L); seg(t * x, -88 * D2R, w, 0.028 * L); seg(t * x, -150 * D2R, w * 0.95, 0.022 * L, 0.015);
    });
    // polegar: sai do tenar (ponta da palma do lado t), deita na face da frente do aro e aponta para o centro;
    // cilindros afinando, com juntas redondas
    const limb = (a, b, r1, r2) => { const d = b.clone().sub(a), k = put(new THREE.CylinderGeometry(r2, r1, d.length(), 7), sk, (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, hand); k.quaternion.setFromUnitVectors(UPY, d.normalize()); return k; };
    const knob = (p, r) => put(new THREE.IcosahedronGeometry(r, 1), sk, p.x, p.y, p.z, hand);
    const zf = rimR + 0.0105, tb = V(t * 0.037, 0.03, 0.05), tm = V(t * 0.042, 0.011, zf + 0.002), tt = V(t * 0.045, -0.02, zf);
    knob(V(t * 0.031, 0.034, 0.058), 0.022).scale.set(0.8, 0.6, 1.25);   // tenar: a carne entre a palma e o polegar
    knob(tb, 0.0118); limb(tb, tm, 0.0118, 0.0102); knob(tm, 0.0102); limb(tm, tt, 0.0102, 0.0085);
    knob(tt, 0.0085).scale.set(1, 1, 0.8);   // ponta, um pouco achatada contra o aro
    const watch = side < 0 ? put(new THREE.BoxGeometry(0.05, 0.03, 0.05), mat('#1a1a1c'), 0, 0, 0) : null;
    if (watch) put(new THREE.PlaneGeometry(0.026, 0.02), glow('#9fffd2', 0.08, 1), 0, 0, 0.026, watch);
    // ombro: no modelo, x do lado de fora do braço. side local do volante → modelo: x local +1 = direita = −x do modelo
    const sh = V(ex - side * 0.19, ey - 0.24, ez - 0.04);
    return { side, upper, fore, cuff, hand, watch, sh, A: armL[0], B: armL[1], wristL: V(0, Rf + 0.006, 0.092) };
  };
  o.arms = [mkArm(-1), mkArm(1)];

  // ---------- tela central, ar, saídas de ar, botões, alavanca de câmbio
  if (!heavy) {
    const sw = 0.2, sh = 0.12, scr = facing(0, top - 0.075, z0 - 0.015, 6 * D2R);
    box(sw + 0.025, sh + 0.025, 0.03, BLACK, 0, 0, -0.016, scr);
    const tx = canvasTex(512, 320); o.scr = tx;
    put(new THREE.PlaneGeometry(sw, sh), Object.assign(glow('#ffffff'), { map: tx.t }), 0, 0, 0.001, scr);
    const cp = facing(0, top - 0.22, z0 + 0.01, -4 * D2R);   // ar-condicionado
    box(0.24, 0.085, 0.02, '#17181b', 0, 0, -0.01, cp);
    for (const x of [-0.08, 0.08]) { const k = put(new THREE.CylinderGeometry(0.021, 0.023, 0.022, 10), mat('#2b2d31'), x, 0, 0.011, cp); k.rotation.x = Math.PI / 2;
      put(new THREE.PlaneGeometry(0.03, 0.004), glow('#ff9a2a', 0.06, 1), x, 0.03, 0.002, cp); }
    for (let i = 0; i < 4; i++) put(new THREE.PlaneGeometry(0.016, 0.009), glow(i === 1 ? '#ffb02a' : '#7fd8ff', i === 1 ? 0.9 : 0.06, 1), -0.027 + i * 0.018, -0.022, 0.002, cp);
    put(new THREE.CircleGeometry(0.008, 3), glow('#ff3a2a', 0.12, 1), 0, 0.02, 0.002, cp).rotation.z = Math.PI / 2;   // pisca-alerta
    for (const x of [-0.145, 0.145, -(hw - 0.13), hw - 0.13]) {   // saídas de ar
      const vg = facing(x, top - 0.08, z0 - 0.004, 0);
      box(0.08, 0.045, 0.02, '#141517', 0, 0, -0.01, vg);
      for (const y of [-0.012, 0, 0.012]) box(0.074, 0.004, 0.006, '#34373c', 0, y, 0.003, vg);
    }
    // console, câmbio e freio de mão
    box(0.2, 0.26, 0.9, '#202226', 0, bot - 0.02, ez + 0.1);
    box(0.22, 0.03, 0.42, TRIM, 0, bot + 0.12, ez - 0.25);   // apoio de braço
    beam(V(0, bot + 0.1, ez + 0.32), V(0, bot + 0.26, ez + 0.28), 0.014, 0.014, '#18191b');
    put(new THREE.IcosahedronGeometry(0.03, 0), mat('#2a2b2e'), 0, bot + 0.28, ez + 0.28);
    o.prnd = ['P', 'R', 'N', 'D'].map((_, i) => put(new THREE.PlaneGeometry(0.01, 0.01), glow(i === 3 ? '#ffffff' : '#cfcfcf', 0.08), 0.06, bot + 0.135, ez + 0.36 - i * 0.016));
    for (const k of o.prnd) k.rotation.x = -Math.PI / 2;
  } else {   // pesados: painel reto com botões (seta, freio-motor), rádio PX no teto
    for (let i = 0; i < 8; i++) {
      put(new THREE.PlaneGeometry(0.022, 0.016), glow(['#ffae1a', '#35ff4a', '#7fd8ff', '#ffffff'][i % 4], 0.07, 1), -sx * (0.05 + i * 0.032), top - 0.05, z0 - 0.025).rotation.y = Math.PI;
    }
    const cb = facing(-sx * 0.25, s.wt + 0.06, s.zt - 0.25, -15 * D2R);
    box(0.3, 0.08, 0.2, '#1b1c1f', 0, 0, -0.1, cb);
    put(new THREE.PlaneGeometry(0.07, 0.02), glow('#ff3a1a', 0.7), -0.06, 0, 0.002, cb);
  }

  // ---------- montantes, teto, quebra-sol, retrovisor, portas, colunas
  const pw = heavy ? 0.12 : 0.075, bus = s.kind === 'bus';
  const sy = ey - 0.76, fl = sy - 0.3;   // assento (~76 cm abaixo do olho) e assoalho
  for (const k of [-1, 1]) {
    beam(V(k * (hw - 0.03), s.belt - 0.02, s.zf - 0.03), V(k * (s.hwt - 0.02), s.wt + 0.02, s.zt), pw, 0.05, heavy ? HVYWALL : PILLAR);   // coluna A
    const vis = box(heavy ? 0.5 : 0.34, 0.016, heavy ? 0.22 : 0.17, heavy ? '#4a4c50' : '#a79f92', k * (s.hwt - (heavy ? 0.32 : 0.24)), s.wt - 0.03, s.zt - 0.13);   // quebra-sol
    vis.rotation.x = -6 * D2R;
    // porta: painel até a janela, apoio, maçaneta e o botão do vidro aceso
    // (fora do ônibus, do assoalho ao vidro e do para-brisa ao fundo da cabine: por dentro, nada do asfalto aparece)
    const dz0 = bus ? ez - 0.8 : s.zr, dz1 = s.zf - 0.08, db = bus ? bot - 0.15 : fl - 0.02;
    box(0.06, s.belt - db, dz1 - dz0, '#2b2d31', k * hw, (s.belt + db) / 2, (dz0 + dz1) / 2);
    if (s.rear) box(0.065, s.belt - fl - 0.06, 0.012, '#1c1d20', k * hw, (s.belt + fl) / 2, ez - 0.62);   // junta da porta de trás
    box(0.04, 0.03, dz1 - dz0 - 0.1, TRIM, k * (hw - 0.02), s.belt + 0.005, (dz0 + dz1) / 2);   // soleira da janela
    box(0.09, 0.04, 0.32, '#36393e', k * (hw - 0.06), s.belt - 0.2, ez - 0.05);                   // apoio de braço
    box(0.02, 0.02, 0.08, CHROME, k * (hw - 0.035), s.belt - 0.09, ez + 0.3);                     // maçaneta
    put(new THREE.PlaneGeometry(0.03, 0.012), glow('#ffffff', 0.05, 1), k * (hw - 0.102), s.belt - 0.178, ez - 0.02).rotation.x = -Math.PI / 2;
    if (s.kind === 'car' && s.rear) {   // coluna B e C
      beam(V(k * hw, s.belt, ez - 0.55), V(k * (s.hwt - 0.01), s.H, ez - 0.6), 0.06, 0.12, PILLAR);
      beam(V(k * hw, s.belt, s.zr + 0.35), V(k * (s.hwt - 0.01), s.H, s.zr + 0.75), 0.06, 0.32, PILLAR);
    }
  }
  box(2 * s.hwt + 0.04, 0.03, Math.max(0.3, s.zt - s.zr), heavy ? HVYWALL : LINER, 0, s.H + 0.01, (s.zt + s.zr) / 2);   // teto
  box(2 * s.hwt, s.H - s.wt + 0.06, 0.08, heavy ? HVYWALL : LINER, 0, (s.H + s.wt) / 2 - 0.02, s.zt + 0.01);           // travessa sobre o para-brisa
  if ((!heavy || s.kind === 'truck') && s.wall !== 2) {   // retrovisor interno (furgão e cavalo: parede cega atrás, não têm)
    // preso ao para-brisa, logo abaixo do teto (zg: o z do vidro na altura y)
    const zg = (y) => s.zt + ((s.wt - y) / (s.wt - s.belt)) * (s.zf - s.zt), my = s.wt - 0.14;
    beam(V(0, s.wt - 0.05, zg(s.wt - 0.05) - 0.01), V(0, my + 0.02, zg(my) - 0.07), 0.015, 0.015, '#222326');
    mirror(V(0, my, zg(my) - 0.08), 0.235, 0.055, V(0, -0.03, -1), 384, { inner: true });
  }
  // regulagem dos de fora (como se ensina): o centro mira um pouco para DENTRO (in, rad), e a lateral do próprio
  // veículo, que corre quase paralela, ocupa a faixa de dentro do vidro (~1/4); um pouco para baixo (dy)
  const MIR_IN = (k, inw, dy = -0.03) => V(-k * inw, dy, -1);
  for (const k of [-1, 1]) {   // retrovisores externos: os do modelo de fora (ms); sem eles, moldura própria e braços até a porta
    if (ms) mirror(V(k * ms.x, ms.y, ms.z), 2 * ms.hw, 2 * ms.hh, MIR_IN(k, 0.035), 256, { frame: null, cap: 10 * D2R, base: V(k * (ms.nx ?? 0), 0, ms.nz ?? -1) });
    else if (heavy) {
      const c = V(k * (hw + 0.3), s.belt + (s.kind === 'bus' ? 0.6 : 0.45), s.zf + (s.kind === 'bus' ? 0.25 : 0)); mirror(c, 0.2, 0.38, MIR_IN(k, 0.025, -0.05), 168, { frame: '#2a2b2e' });
      for (const dy of [-0.15, 0.15]) beam(V(k * (hw - 0.02), c.y + dy, c.z - 0.15), V(c.x - k * 0.09, c.y + dy, c.z - 0.03), 0.025, 0.025, '#2a2b2e');
    } else {
      const c = V(k * (hw + 0.14), Math.max(s.belt + 0.11, ey - 0.3), s.zf - 0.12);
      mirror(c, 0.19, s.wall === 2 ? 0.16 : 0.12, MIR_IN(k, 0.035), 256);
      box(0.12, 0.05, 0.09, '#1d1e21', k * (hw + 0.05), c.y - 0.06, c.z + 0.02);
    }
  }
  put(new THREE.BoxGeometry(0.14, 0.012, 0.06), glow('#fff1d0', 0.05), 0, s.H - 0.008, s.zt - 0.28);   // luz de cortesia (apagada)
  box(2 * hw, 0.04, Math.max(0.5, s.zf - s.zr), FLOOR, 0, fl, (s.zf + s.zr) / 2);   // assoalho
  if (!bus) {   // parede corta-fogo (sob o painel, até o assoalho) e, no carro, o túnel do câmbio
    box(2 * hw, bot - fl + 0.04, 0.05, FLOOR, 0, (bot + fl) / 2, s.zf - 0.05);
    const tb = box(2 * hw, 0.05, 0.3, FLOOR, 0, fl + 0.1, s.zf - 0.18); tb.rotation.x = 35 * D2R;   // assoalho subindo para os pedais
    if (s.kind === 'car') box(0.26, 0.17, s.zf - s.zr - 0.4, '#1a1b1e', 0, fl + 0.085, (s.zf + s.zr) / 2 + 0.1);
  }
  if (s.kind === 'car' && s.rear) box(2 * hw, s.belt - fl + 0.02, 0.05, '#2b2d31', 0, (s.belt + fl) / 2, s.zr);   // fundo do porta-malas

  // ---------- bancos
  // head: encosto de cabeça. O do motorista vai sem ele e com o encosto baixo: o olho está logo à frente, e olhando
  // para trás ele taparia tudo
  const seat = (x, z, w, c, head = true) => {
    box(w, 0.12, 0.48, c, x, sy, z);
    box(w * 0.8, sy - fl - 0.06, 0.4, '#18191b', x, (sy + fl) / 2 - 0.03, z);   // base, até o assoalho
    for (const k of [-1, 1]) box(0.07, 0.07, 0.44, c, x + k * (w / 2 - 0.035), sy + 0.08, z);   // abas do assento
    const bh = head ? 0.62 : 0.44, b = box(w, bh, 0.11, c, x, sy + 0.03 + bh / 2, z - 0.26); b.rotation.x = -12 * D2R;
    if (head) box(w * 0.5, 0.16, 0.1, c, x, sy + 0.74, z - 0.33);
  };
  if (s.kind === 'car') {
    seat(-ex, ez - 0.05, 0.5, SEATC); seat(ex, ez - 0.05, 0.5, SEATC, false);
    if (s.rear) {
      const rz = ez - 0.95, rw = 2 * hw - 0.2;
      box(rw, 0.14, 0.5, SEATC, 0, sy, rz); box(rw, sy - fl - 0.06, 0.46, '#18191b', 0, (sy + fl) / 2 - 0.03, rz);
      const rb = box(rw, 0.6, 0.12, SEATC, 0, sy + 0.34, ez - 1.25); rb.rotation.x = -14 * D2R;
      for (const k of [-1, 1]) box(0.24, 0.14, 0.09, SEATC, k * (hw - 0.4), sy + 0.7, ez - 1.33);   // encostos de cabeça
      box(2 * hw, 0.03, 0.4, '#1b1c1f', 0, s.belt + 0.02, s.zr + 0.25);   // tampão
    }
  } else if (s.kind === 'truck') { seat(-ex, ez - 0.05, 0.55, FABRIC); seat(ex, ez - 0.05, 0.55, FABRIC, false); }
  if (s.wall) {   // parede do fundo da cabine (picape e caminhão: com vidro; van e cavalo: cega)
    const ww = 2 * hw, z = s.zr;
    if (s.wall === 1) {
      box(ww, s.belt + 0.05 - (sy - 0.3), 0.05, s.kind === 'car' ? '#2b2d31' : HVYWALL, 0, (s.belt + 0.05 + sy - 0.3) / 2, z);
      box(ww, s.H - s.belt - 0.33, 0.05, s.kind === 'car' ? LINER : HVYWALL, 0, (s.H + s.belt + 0.33) / 2, z);
      for (const k of [-1, 1]) box(hw - 0.45, 0.3, 0.05, s.kind === 'car' ? LINER : HVYWALL, k * (hw + 0.45) / 2, s.belt + 0.2, z);
    } else box(ww, s.H - sy + 0.3, 0.05, s.kind === 'car' ? '#33363b' : '#3d4a5c', 0, (s.H + sy - 0.3) / 2, z);
  }
  if (s.kind === 'bus') {   // ônibus: divisória do motorista, fileiras de bancos, balaústres, luzes do salão
    box(0.95, 1.1, 0.05, '#4f5357', ex + sx * 0.0, bot + 0.1, ez - 0.55);
    seat(ex, ez - 0.05, 0.5, '#26282c');
    const fl = 0.38;
    box(2 * hw, 0.04, s.zf - s.zr, '#3a3d40', 0, fl, (s.zf + s.zr) / 2);
    for (const k of [-1, 1]) {
      box(0.05, s.belt - fl, s.zf - s.zr - 0.2, HVYWALL, k * hw, (s.belt + fl) / 2, (s.zf + s.zr) / 2 - 0.1);
      box(0.05, s.H - 2.45, s.zf - s.zr, HVYWALL, k * hw, (s.H + 2.45) / 2, (s.zf + s.zr) / 2);
      for (let z = s.zr + 0.6; z < ez - 0.8; z += 1.45) beam(V(k * hw, s.belt, z), V(k * hw, 2.46, z), 0.06, 0.09, '#5c5f63');
      put(new THREE.BoxGeometry(0.1, 0.025, ez - 0.7 - s.zr), glow('#fff4dc', 0.04, 0.6), k * 0.55, s.H - 0.012, (ez - 0.7 + s.zr) / 2);
      put(new THREE.CylinderGeometry(0.018, 0.018, ez - 1.0 - s.zr, 6), mat(CHROME), k * 0.4, 2.2, (ez - 1.0 + s.zr) / 2).rotation.x = Math.PI / 2;
    }
    let row = 0;
    for (let z = ez - 1.7; z > s.zr + 0.8; z -= 0.85, row++) for (const k of [-1, 1]) {
      const x = k * (hw - 0.47);
      box(0.88, 0.1, 0.42, BUSSEAT, x, 0.85, z);
      const b = box(0.88, 0.62, 0.08, BUSSEAT, x, 1.17, z - 0.22); b.rotation.x = -10 * D2R;
      box(0.88, 0.04, 0.04, CHROME, x, 1.5, z - 0.26);
      if (row % 2 === 0) put(new THREE.CylinderGeometry(0.02, 0.02, s.H - fl, 6), mat(POLE), k * 0.29, (s.H + fl) / 2, z - 0.3);
    }
  }
  if (s.kind === 'truck' && s.wall === 2) box(2 * hw - 0.1, 0.5, 0.04, '#3d4a5c', 0, s.H - 0.3, s.zr + 0.05);   // cortina do leito

  // luzes da noite: a do painel (âmbar) ilumina mãos e volante; a da tela, azulada
  o.pl = new THREE.PointLight('#ffb36b', 0, 1.3, 2); o.pl.position.set(ex, cy, z0 - 0.15); root.add(o.pl);
  o.ps = new THREE.PointLight('#8fb6ff', 0, 1.2, 2); o.ps.position.set(0, top - 0.06, z0 - 0.2); root.add(o.ps);
  return o;
}

// ---------------------------------------------------------------- desenhos que mudam (LCD, tela)
function drawLcd(cl, gear, kmh, clock, moto) {
  const { g, t } = cl.lcd, key = gear + '|' + Math.round(kmh) + '|' + clock;
  if (cl.key === key) return; cl.key = key;
  g.fillStyle = '#04070b'; g.fillRect(0, 0, 128, 160);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  if (moto) {
    g.fillStyle = '#e8f6ff'; g.font = 'bold 54px sans-serif'; g.fillText(String(Math.round(kmh)), 64, 62);
    g.font = '600 16px sans-serif'; g.fillStyle = '#7fb6d9'; g.fillText('km/h', 64, 98);
    g.font = 'bold 26px sans-serif'; g.fillStyle = '#ffcf6a'; g.fillText(gear, 64, 132);
  } else {
    g.fillStyle = '#ffffff'; g.font = 'bold 64px sans-serif'; g.fillText(gear, 64, 64);
    g.fillStyle = '#8fd0ff'; g.font = '600 22px sans-serif'; g.fillText(Math.round(kmh) + ' km/h', 64, 116);
    g.fillStyle = '#7f8a96'; g.font = '600 18px sans-serif'; g.fillText(clock, 64, 145);
  }
  t.needsUpdate = true;
}
// tela do GPS (desenhada em 256×160, a textura tem o dobro): o mapa de verdade (gps, ver src/gps.js) ou, enquanto
// ele carrega, quadras de 70 m; a rota e o veículo embaixo, a barra de cima com hora, rumo e velocidade
const GPS_CAR = (160 - 34 - 22) / (160 - 22);   // altura do veículo na área do mapa (0 topo, 1 base)
function drawScreen(sc, p, bearing, clock, gps) {
  const { g, t } = sc, W = 256, H = 160;
  g.setTransform(2, 0, 0, 2, 0, 0);
  g.fillStyle = '#0b1320'; g.fillRect(0, 0, W, H);
  const img = gps?.(p, bearing, GPS_CAR);
  if (img) {
    const night = clamp(p.night || 0, 0, 1);   // de noite, o modo escuro dos GPS
    if (night > 0.5) g.filter = 'invert(0.9) hue-rotate(180deg) saturate(0.7) brightness(0.9)';
    g.drawImage(img, 0, 22, W, H - 22); g.filter = 'none';
  } else {
  g.save(); g.beginPath(); g.rect(0, 22, W, H - 22); g.clip();
  g.translate(W / 2, H - 34); g.rotate(-bearing * D2R);
  const k = 0.9, Q = 70, ox = ((p.x % Q) + Q) % Q, oz = ((p.z % Q) + Q) % Q;
  g.strokeStyle = '#26364d'; g.lineWidth = 7;
  for (let i = -4; i <= 4; i++) {
    g.beginPath(); g.moveTo((i * Q - ox) * k, -300); g.lineTo((i * Q - ox) * k, 300); g.stroke();
    g.beginPath(); g.moveTo(-300, (i * Q - oz) * k); g.lineTo(300, (i * Q - oz) * k); g.stroke();
  }
  g.restore();
  g.strokeStyle = '#3d8bff'; g.lineWidth = 6; g.beginPath(); g.moveTo(W / 2, H - 34); g.lineTo(W / 2, 26); g.stroke();
  }
  g.fillStyle = '#ffffff'; g.strokeStyle = '#1a3d7a'; g.lineWidth = 2; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(W / 2, H - 48); g.lineTo(W / 2 + 10, H - 24); g.lineTo(W / 2, H - 30); g.lineTo(W / 2 - 10, H - 24); g.closePath(); g.stroke(); g.fill();
  g.fillStyle = '#060a12'; g.fillRect(0, 0, W, 22);
  g.fillStyle = '#d8e6f5'; g.font = '600 15px sans-serif'; g.textBaseline = 'middle';
  g.textAlign = 'left'; g.fillText(clock, 8, 11);
  const dirs = ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'];
  g.textAlign = 'center'; g.fillText(dirs[Math.round(bearing / 45) % 8] + '  ' + Math.round(bearing) + '°', W / 2, 11);
  g.textAlign = 'right'; g.fillText(Math.round(p.kmh || 0) + ' km/h', W - 8, 11);
  t.needsUpdate = true;
}

// ---------------------------------------------------------------- o interior desenhado
const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), tA = new THREE.Vector3(), tB = new THREE.Vector3(), tC = new THREE.Vector3(), tD = new THREE.Vector3();
const qz = new THREE.Quaternion(), zAx = new THREE.Vector3(0, 0, 1), yAx = new THREE.Vector3(0, 1, 0);
const SKY = new THREE.Color(), GND = new THREE.Color(), mT = new THREE.Matrix4(), mR = new THREE.Matrix4(), tD4 = new THREE.Matrix4(), eu = new THREE.Euler();

function limb(m, a, b, r) {   // cilindro (altura 1, eixo y) esticado de a até b
  tD.subVectors(b, a); const L = tD.length(); if (L < 1e-5) return;
  m.position.addVectors(a, b).multiplyScalar(0.5); m.quaternion.setFromUnitVectors(yAx, tD.divideScalar(L)); m.scale.set(r, L, r);
}
function ik(S, H, A, B, pole, out) {   // dois ossos: cotovelo no plano de S, H e do polo
  tA.subVectors(H, S); const d = clamp(tA.length(), 1e-3, A + B - 1e-4); tA.normalize();
  const along = (A * A - B * B + d * d) / (2 * d), h = Math.sqrt(Math.max(0, A * A - along * along));
  tB.copy(pole).addScaledVector(tA, -pole.dot(tA)).normalize();
  return out.copy(S).addScaledVector(tA, along).addScaledVector(tB, h);
}

export class Cockpit {
  /** mirrorOf(ty): o vidro do retrovisor externo do modelo de fora (life.js vehicleMirror) */
  /** gps(p, bearing, carY): o canvas do mapa da tela do GPS (src/gps.js), ou null enquanto carrega */
  constructor(mirrorOf, gps) {
    this.mirrorOf = mirrorOf; this.gps = gps;
    this.scene = new THREE.Scene();
    this.cam = new THREE.PerspectiveCamera(60, 1, 0.025, 40);
    this.cam.matrixAutoUpdate = false; this.cam.matrixWorldAutoUpdate = false;
    this.hemi = new THREE.HemisphereLight('#ffffff', '#888888', 1);
    this.sun = new THREE.DirectionalLight('#ffffff', 1);
    this.scene.add(this.hemi, this.sun, this.sun.target);
    this.M = new THREE.Matrix4(); this.Mi = new THREE.Matrix4(); this.eye = new THREE.Vector3(); this.q = new THREE.Quaternion();
    this.hd = { sid: -1, prev: new THREE.Vector3() };
    // câmeras dos espelhos (mundo e interior): projeção montada à mão a cada quadro, nunca refeita pelo three
    const mk = () => { const c = new THREE.PerspectiveCamera(); c.matrixAutoUpdate = false; c.matrixWorldAutoUpdate = false; c.updateProjectionMatrix = () => {}; return c; };
    this.mw = mk(); this.mi = mk(); this.mRR = 0; this.fr = new THREE.Frustum(); this.sph = new THREE.Sphere();
    this.cache = new Map(); this.cur = null;
  }
  /** a carroceria exatamente como é desenhada (sim.js render + GLSL_BODY em life.js): rumo, rampa, caimento da pista
   *  e a suspensão (sobe/desce, arfagem e rolagem em torno do pivô a 0,45 m; na moto, do chão). Fica em this.M. */
  body(p) {
    const s = seatOf(p.ty), c = p.cab || {}, kp = s.kp || 0, g = p.g || 0;
    let yaw = p.yaw, px = p.x, py = p.y, pz = p.z;
    if (kp) { px += Math.sin(yaw) * kp; pz += Math.cos(yaw) * kp; py += g * kp; yaw += c.dy || 0; }   // cavalo: no pino, com o rumo dele
    Z.set(Math.sin(yaw), g, Math.cos(yaw)).normalize();
    const hl = Math.hypot(Z.x, Z.z) || 1; X.set(Z.z / hl, c.cr || 0, -Z.x / hl); X.addScaledVector(Z, -X.dot(Z)).normalize();
    Y.crossVectors(Z, X);
    const M = this.M.makeBasis(X, Y, Z).setPosition(px, py, pz);
    if (kp) M.multiply(mT.makeTranslation(0, 0, -kp));
    const piv = s.kind === 'moto' ? 0 : 0.45;
    M.multiply(mT.makeTranslation(0, piv + (c.h || 0), 0)).multiply(mR.makeRotationZ(c.r || 0)).multiply(mR.makeRotationX(c.p || 0)).multiply(mT.makeTranslation(0, -piv, 0));
    return M;
  }
  /** rumo do que se dirige (na carreta, o do cavalo) */
  yawOf(p) { return p.yaw + (seatOf(p.ty).kp ? p.cab?.dy || 0 : 0); }
  /** referencial do veículo e o olho do motorista no mundo (sem a cabeça) */
  place(p) {
    const seat = cockpitSeat(p.ty, p.left); this.body(p);
    return this.eye.set(seat.x, seat.y, seat.z).applyMatrix4(this.M);
  }
  /** A CABEÇA DO MOTORISTA, como a de uma pessoa sentada: o tronco vai preso ao banco e a cabeça, sobre o pescoço, é
   *  uma massa com mola e amortecedor. A força que ela sente no referencial do carro (a aceleração ao contrário mais a
   *  gravidade inclinada pela carroceria) a desloca — curva à esquerda: cabeça para a direita; freada: para a frente,
   *  acenando; lombada: o banco sobe primeiro — e a inclina um pouco junto. A rotação acompanha a carroceria (rola e
   *  arfa com ela), mas o reflexo do labirinto endireita a cabeça em ~0,35 s, até ~60% do tombo; a rampa da via não
   *  (quem dirige olha ao longo da pista). hdg: rumo da cabeça (graus, convenção da câmera, já suavizado); lookYaw /
   *  lookPitch: o olhar livre (botão direito), em graus. Devolve { pos, q } da câmera. */
  ride(p, dt, hdg, lookYaw, lookPitch) {
    const seat = cockpitSeat(p.ty, p.left), c = p.cab || {}, H = this.hd, G = 9.81;
    const M = this.body(p), anchor = tA.set(seat.x, seat.y, seat.z).applyMatrix4(M);
    dt = Math.min(dt || 0, 0.1);
    if (H.sid !== p.sid || !(dt > 0) || anchor.distanceToSquared(H.prev) > 25) {   // outro veículo, salto: parte do repouso
      Object.assign(H, { sid: p.sid, u: [0, 0, 0], v: [0, 0, 0], nod: 0, nodV: 0, lean: 0, leanV: 0, cR: 0, cP: 0, vy: 0, ayS: 0, n: 0 });
      H.prev.copy(anchor);
    }
    // aceleração vertical do banco (rampa e suspensão), por diferenças, filtrada; as horizontais vêm da simulação
    if (dt > 0) {
      const vy = (anchor.y - H.prev.y) / dt, ay = H.n++ > 1 ? clamp((vy - H.vy) / dt, -20, 20) : 0;
      H.vy = vy; H.prev.copy(anchor); H.ayS += (ay - H.ayS) * Math.min(1, dt * 15);
    }
    const rb = (c.r || 0) + Math.atan(c.cr || 0), pb = c.p || 0;   // tombo da carroceria: rolagem (+ = esquerda sobe) e arfagem (+ = nariz desce)
    const fx = clamp(-(c.ay || 0) - G * Math.sin(rb), -12, 12), fz = clamp(-(c.ax || 0) + G * Math.sin(pb), -12, 12), fy = -H.ayS;
    // molas, em passos curtos: lateral e para a frente ~1,4 Hz; para trás o encosto segura; vertical, a coluna, ~2,7 Hz
    const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n, u = H.u, v = H.v, F = [fx, fy, fz], Zt = [0.6, 0.45, 0.6];
    for (let i = 0; i < n; i++) {
      const W = [9, 17, u[2] < 0 ? 22 : 9];
      for (let k = 0; k < 3; k++) { v[k] += (F[k] - W[k] * W[k] * u[k] - 2 * Zt[k] * W[k] * v[k]) * h; u[k] += v[k] * h; }
      // aceno (freada: a cabeça cai para a frente) e inclinação para fora da curva; o pescoço segura (~1,3 Hz)
      H.nodV += (64 * (0.006 * fz - H.nod) - 8 * H.nodV) * h; H.nod += H.nodV * h;
      H.leanV += (64 * (-0.005 * fx - H.lean) - 8 * H.leanV) * h; H.lean += H.leanV * h;
    }
    u[0] = clamp(u[0], -0.08, 0.08); u[1] = clamp(u[1], -0.05, 0.05); u[2] = clamp(u[2], -0.06, 0.08);
    const K = seat.moto ? 0.5 : 0.6, kr = 1 - Math.exp(-dt / 0.35);
    H.cR += (K * rb - H.cR) * kr; H.cP += (K * pb - H.cP) * kr;
    const roll = rb - H.cR + clamp(H.lean, -0.08, 0.08), down = pb - H.cP + clamp(H.nod, -0.06, 0.08);
    const pos = this.eye.set(seat.x + u[0], seat.y + u[1], seat.z + u[2]).applyMatrix4(M);
    // olhar: rumo da cabeça, rampa da via, o tombo que sobrou (roll + = esquerda sobe: a câmera gira junto, horário)
    // e por cima o olhar livre
    eu.set(Math.atan(p.g || 0) - down, -hdg * D2R, -roll, 'YXZ'); this.q.setFromEuler(eu);
    eu.set(lookPitch * D2R, -lookYaw * D2R, 0, 'YXZ'); this.q.multiply(qz.setFromEuler(eu));
    return { pos, q: this.q };
  }
  /** o que o som precisa de dentro (soundCabin): voz, velocidade, relé da seta, motor em relação ao ouvido */
  cabin(p) {
    const s = seatOf(p.ty), cab = p.cab;
    const blink = !!cab && !!cab.bl && fract(performance.now() / 1000 * 1.5 + 1 + (cab.ph || 0)) < 0.5;
    return { sid: p.sid, v: p.v, blink, fwd: s.eng - s.z, moto: s.kind === 'moto', ex: this.eye.x, ey: this.eye.y, ez: this.eye.z };
  }
  get(ty, left) {
    const key = ty + '|' + (left ? 1 : 0); let o = this.cache.get(key);
    if (!o) { o = build(ty, left, this.mirrorOf?.(ty)); this.cache.set(key, o); }
    if (this.cur !== o) { if (this.cur) this.scene.remove(this.cur.root); this.scene.add(o.root); this.cur = o; }
    return o;
  }
  /** O reflexo de um espelho: o olho espelhado no plano do vidro (E') olha através do retângulo do vidro — frustum
   *  fora do eixo com o plano próximo no próprio vidro, então o que está atrás dele (porta, moldura) fica de fora.
   *  Desenha o mundo e, por cima, o interior (bancos, colunas, vidro traseiro) no alvo do espelho. */
  mirror(renderer, world, camera, m) {
    const M = this.M, gm = m.glass.matrixWorld, cw = this.mw, ci = this.mi;
    const c = tA.setFromMatrixPosition(gm).applyMatrix4(M);
    X.setFromMatrixColumn(gm, 0).transformDirection(M); Y.setFromMatrixColumn(gm, 1).transformDirection(M); Z.setFromMatrixColumn(gm, 2).transformDirection(M);
    const E = tB.copy(camera.position), e = tD.subVectors(E, c).dot(Z);
    if (e <= 0.01) return false;   // o olho atrás do vidro
    E.addScaledVector(Z, -2 * e);   // E'
    tC.subVectors(c, E); const ox = -tC.dot(X), oy = tC.dot(Y), near = e + 0.003, k = near / e;   // x da câmera = −x do vidro
    X.negate(); Z.negate();
    cw.matrixWorld.makeBasis(X, Y, Z).setPosition(E); cw.matrixWorldInverse.copy(cw.matrixWorld).invert();
    const rev = renderer.state.buffers.depth.getReversed(); cw._reversedDepth = ci._reversedDepth = rev;
    cw.projectionMatrix.makePerspective((ox - m.w / 2) * k, (ox + m.w / 2) * k, (oy + m.h / 2) * k, (oy - m.h / 2) * k, near, camera.far, cw.coordinateSystem, rev);
    cw.projectionMatrixInverse.copy(cw.projectionMatrix).invert();
    ci.matrixWorld.multiplyMatrices(this.Mi, cw.matrixWorld); ci.matrixWorldInverse.copy(ci.matrixWorld).invert();
    ci.projectionMatrix.copy(cw.projectionMatrix); ci.projectionMatrixInverse.copy(cw.projectionMatrixInverse);
    renderer.setRenderTarget(m.rt); renderer.clear();
    renderer.render(world, cw);
    // o interior só no retrovisor de dentro; nos de fora ele está escondido pela lataria (que o mundo já desenhou)
    if (m.inner) { renderer.clearDepth(); renderer.render(this.scene, ci); }
    return true;
  }
  /** desenha por cima do mundo já desenhado. env: { scene (o mundo), hemi, sun, rpm (soundRpm), timeH } */
  draw(renderer, camera, p, env, dt) {
    const o = this.get(p.ty, p.left), s = o.s, now = performance.now(), t = now / 1000, night = clamp(p.night || 0, 0, 1);
    if (o.sid !== p.sid) { o.sid = p.sid; o.t0 = now; o.spin = 0; o.spd = 0; o.rpm = 0; o.scrT = 0;   // outro veículo: o check das luzes, as cores do motorista
      if (o.arms) { let h = (p.sid * 2654435761) >>> 0; const sk = SKIN[h % SKIN.length]; h = (h >>> 5) * 7 + 3; const sl = SLEEVE[h % SLEEVE.length], short = ((h >>> 4) & 3) === 0;
        for (const a of o.arms) { a.upper.material = mat(sl); a.fore.material = mat(short ? sk : sl); a.cuff.material = mat(sk); a.hand.traverse((m) => { if (m.isMesh) m.material = mat(sk); }); a.short = short; } } }
    // câmera: a do mundo no referencial do carro
    this.Mi.copy(this.M).invert();
    const oc = this.cam; oc.matrixWorld.multiplyMatrices(this.Mi, camera.matrixWorld); oc.matrixWorldInverse.copy(oc.matrixWorld).invert();
    const vw = camera.view?.enabled ? camera.view : null, vk = vw ? `${vw.fullWidth},${vw.fullHeight},${vw.offsetX}` : '';   // deslocamento do painel de trânsito
    if (oc.fov !== camera.fov || oc.aspect !== camera.aspect || oc.userData.vk !== vk) {
      oc.fov = camera.fov; oc.aspect = camera.aspect; oc.userData.vk = vk;
      if (vw) oc.setViewOffset(vw.fullWidth, vw.fullHeight, vw.offsetX, vw.offsetY, vw.width, vw.height); else oc.clearViewOffset();   // as duas já refazem a projeção
      oc.updateProjectionMatrix();
    }
    // luz: o céu e o sol de fora, mais fracos sob o teto (o sol entra mais quando está baixo, pelas janelas)
    const he = env.hemi, su = env.sun;
    SKY.copy(he.color); GND.copy(he.groundColor);
    this.hemi.color.copy(SKY); this.hemi.groundColor.copy(GND); this.hemi.intensity = he.intensity * (o.moto ? 1 : 0.55);
    tC.subVectors(su.position, su.target.position).normalize().transformDirection(this.Mi);
    const open = o.moto ? 1 : clamp(Math.hypot(tC.x, tC.z) * 1.25 - 0.1, 0.15, 1);
    this.sun.color.copy(su.color); this.sun.intensity = su.intensity * 0.6 * open; this.sun.position.copy(tC); this.sun.target.position.set(0, 0, 0);
    // ponteiros, setas, luzes
    const cab = p.cab || { st: 0, bl: 0, ph: 0 }, kmh = Math.abs(p.kmh ?? p.v * 3.6), r = env.rpm, k = 1 - Math.exp(-dt * 10);
    let rpm;
    if (r) rpm = r.rpm / 1000;
    else { const idle = o.heavy ? 0.6 : o.moto ? 1.3 : 0.8, gs = o.heavy ? 14 : o.moto ? 30 : 32; rpm = idle + (kmh < 3 ? 0 : (0.3 + 0.7 * ((kmh % gs) / gs)) * (s.rl * 0.55 - idle)); }
    o.rpm += (rpm - o.rpm) * k; o.spd += (kmh - o.spd) * k;
    const cl = o.cl, needle = (pv, v) => { pv.rotation.z = (120 - 240 * clamp(v / pv.userData.max, 0, 1.02)) * D2R; };
    needle(cl.rpm, o.rpm); if (cl.spd) needle(cl.spd, o.spd);
    const lit = !!cab.bl && fract(t * 1.5 + 1 + (cab.ph || 0)) < 0.5, check = now - o.t0 < 1800, dim = 0.92 - 0.25 * night;
    const set = (m, on, base) => m.material.color.copy(m.material.userData.c).multiplyScalar((on ? 1 : base ?? m.material.userData.base) * dim);
    for (const g of o.glows) { const u = g.userData; g.color.copy(u.c).multiplyScalar(Math.max(u.base, u.nt * night) * dim); }
    set(cl.L, lit && cab.bl < 0); set(cl.R, lit && cab.bl > 0); set(cl.head, night > 0.35 || check);
    for (const w of cl.warn) set(w, check);
    const gear = r ? (r.auto ? 'D' : String(r.gear)) : kmh < 0.5 ? 'N' : 'D';
    const hh = Math.floor(env.timeH ?? 12), mm = Math.floor(((env.timeH ?? 12) % 1) * 60), clock = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
    drawLcd(cl, kmh < 0.5 && !r ? 'N' : gear, o.spd, clock, o.moto);
    if (o.prnd) { const auto = !r || r.auto; o.prnd.forEach((m, i) => { m.visible = auto; set(m, i === 3 && kmh >= 0.5 || i === 0 && kmh < 0.5); }); }
    if (o.scr && now - o.scrT > 250) { o.scrT = now; drawScreen(o.scr, p, ((180 - this.yawOf(p) / D2R) % 360 + 360) % 360, clock, this.gps); }
    if (o.pl) { o.pl.intensity = 0.05 * night; o.ps.intensity = 0.03 * night; }
    // volante: o ângulo das rodas da frente × relação de direção; as mãos o acompanham até ~100° e depois deslizam
    if (o.mount) {
      const want = clamp((cab.st || 0) * o.ratio, -o.maxSpin, o.maxSpin);
      o.spin += (want - o.spin) * (1 - Math.exp(-dt * 14)); o.spinG.rotation.z = o.spin;
      o.lever.rotation.z = (cab.bl > 0 ? 1 : cab.bl < 0 ? -1 : 0) * -0.14;
      o.mount.updateMatrix();
      const hs = clamp(o.spin, -1.7, 1.7);
      for (const a of o.arms) {
        const ang = a.side * -60 * D2R + hs, gx = -Math.sin(ang) * o.wr, gy = Math.cos(ang) * o.wr;
        a.hand.position.set(gx, gy, 0).applyMatrix4(o.mount.matrix); a.hand.quaternion.copy(o.mount.quaternion).multiply(qz.setFromAxisAngle(zAx, ang));
        a.hand.updateMatrix(); const wrist = a.wristL.clone().applyMatrix4(a.hand.matrix);
        // cotovelo para baixo e para fora (o lado de fora do braço direito é −x do modelo)
        const elbow = ik(a.sh, wrist, a.A, a.B, new THREE.Vector3(-a.side * 0.75, -1, -0.15), new THREE.Vector3());
        limb(a.upper, a.sh, elbow, 1); limb(a.fore, elbow, wrist, 1);
        const cuffA = elbow.clone().lerp(wrist, 0.82); limb(a.cuff, cuffA, wrist, 1); a.cuff.visible = !a.short;
        if (a.watch) { a.watch.position.copy(elbow).lerp(wrist, 0.86); a.watch.quaternion.copy(a.fore.quaternion); }
      }
    }
    const ac = renderer.autoClear; renderer.autoClear = false;
    // espelhos: só os que aparecem na tela; um por quadro em rodízio (todos ao entrar no veículo)
    if (o.mirrors.length && env.scene) {
      o.root.updateMatrixWorld();
      this.fr.setFromProjectionMatrix(tD4.multiplyMatrices(oc.projectionMatrix, oc.matrixWorldInverse), oc.coordinateSystem, oc.reversedDepth);
      const vis = o.mirrors.filter((m) => this.fr.intersectsSphere(this.sph.set(tA.setFromMatrixPosition(m.glass.matrixWorld), Math.max(m.w, m.h) * 0.6)));
      if (vis.length) {
        const todo = now - o.t0 < 100 ? vis : [vis[this.mRR++ % vis.length]];
        const rt = renderer.getRenderTarget(), sm = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
        for (const m of o.mirrors) m.glass.visible = false;   // nenhum vidro dentro do próprio reflexo
        for (const m of todo) this.mirror(renderer, env.scene, camera, m);
        for (const m of o.mirrors) m.glass.visible = true;
        renderer.setRenderTarget(rt); renderer.shadowMap.autoUpdate = sm;
      }
    }
    renderer.clearDepth(); renderer.render(this.scene, oc);
    renderer.autoClear = ac;
  }
}
