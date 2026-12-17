// GPS DO PAINEL: a tela de navegação de dentro do veículo (câmera C) desenha as ruas de verdade, as mesmas que o
// trânsito usa: os eixos das vias de cada bloco carregado (c.net, ver PACOTE em life/net.js), em 2D, no canvas da
// tela. Nada de um segundo mapa WebGL: copiar a imagem dele para a textura do painel sincronizava as GPUs e dava
// um tranco a cada cópia. Cada bloco vira, uma vez, um Path2D por classe de via (coordenadas do bloco); a cada
// desenho só se escolhem os blocos perto do veículo.

const ST = 7;   // valores por ponto no pacote da rede: x, y, z, seção, leito, caimento +, caimento −
// por classe (RANK em life/net.js: motorway, trunk, primary, secondary, tertiary, minor, busway, service, track,
// pedestrian): largura mínima no desenho (m) e cor de dia / de noite
const CLS = [
  { w: 14, d: '#f3a93b', n: '#c9862a' }, { w: 12, d: '#f6c453', n: '#b08a35' }, { w: 11, d: '#fde58a', n: '#8d7f4e' },
  { w: 10, d: '#ffffff', n: '#56627a' }, { w: 9, d: '#ffffff', n: '#56627a' }, { w: 7, d: '#ffffff', n: '#4a5568' },
  { w: 7, d: '#ffffff', n: '#4a5568' }, { w: 4.5, d: '#f4f2ee', n: '#3d4656' }, { w: 3.5, d: '#ece6da', n: '#353d4b' },
  { w: 2.5, d: '#e3ded4', n: '#323946' },
];
const ORDER = [9, 8, 7, 6, 5, 4, 3, 2, 1, 0];   // as maiores por cima

export function initGps({ world }) {
  const cache = new WeakMap();   // c.net → [Path2D por classe]
  function paths(c) {
    let ps = cache.get(c.net);
    if (ps) return ps;
    ps = []; const A = c.net;
    for (let i = 0; i < A.length;) {
      const n = A[i], cls = A[i + 1], o = i + 8;
      i += 8 + n * ST;
      if (cls >= 10 || n < 2) continue;   // trilhos, pontos de ônibus, marcas de esquina
      const p = ps[cls] || (ps[cls] = new Path2D());
      p.moveTo(A[o], A[o + 2]);
      for (let k = 1; k < n; k++) p.lineTo(A[o + k * ST], A[o + k * ST + 2]);
    }
    cache.set(c.net, ps); return ps;
  }
  const routeLine = (g, xz, from, k) => {
    if (!xz || xz.length < 4) return false;
    g.beginPath(); g.moveTo(xz[from], xz[from + 1]);
    for (let i = from + 2; i < xz.length; i += 2) g.lineTo(xz[i], xz[i + 1]);
    return true;
  };

  /** desenha o mapa em g (contexto 2D) no retângulo (x0, y0, w, h), o veículo em (x0 + w/2, y0 + carY·h), a frente
   *  para cima. pose: x, z, kmh; bearing em graus (0 = norte, −z); route = trafficRoute() ou null; night 0…1 */
  function draw(g, pose, bearing, route, x0, y0, w, h, carY, night) {
    const dark = night > 0.5, kmh = Math.abs(pose.kmh || 0);
    const k = 1.25 - Math.min(0.65, kmh / 120);   // px por metro: mais rápido, vê mais longe
    const R = Math.hypot(w, h) / k + 60;          // raio que a tela alcança (m)
    g.save();
    g.beginPath(); g.rect(x0, y0, w, h); g.clip();
    g.fillStyle = dark ? '#1a2130' : '#ece8e0'; g.fillRect(x0, y0, w, h);
    g.translate(x0 + w / 2, y0 + carY * h); g.rotate(-bearing * Math.PI / 180); g.scale(k, k); g.translate(-pose.x, -pose.z);
    g.lineCap = 'round'; g.lineJoin = 'round';
    const near = [];
    for (const c of world.visible) {
      if (!c.net || !c.net.length) continue;
      const b = c.box, dx = Math.max(b.x0 - pose.x, 0, pose.x - b.x0 - b.S), dz = Math.max(b.z0 - pose.z, 0, pose.z - b.z0 - b.S);
      if (Math.hypot(dx, dz) < R) near.push(c);
    }
    // dois passes: o contorno de todas e depois o miolo, para os cruzamentos não ficarem com a borda por cima
    for (const pass of [0, 1]) for (const cl of ORDER) {
      const st = CLS[cl], lw = Math.max(st.w, (pass ? 2.2 : 3.6) / k) + (pass ? 0 : 2.6 / k);
      g.lineWidth = lw; g.strokeStyle = pass ? (dark ? st.n : st.d) : (dark ? '#0d121b' : '#b9b2a5');
      for (const c of near) {
        const p = paths(c)[cl]; if (!p) continue;
        g.save(); g.translate(c.box.x0, c.box.z0); g.stroke(p); g.restore();
      }
    }
    // rota: a da viagem (azul, do ponto atual em diante) ou o caminho que o motorista vai fazer (amarelo)
    const t = route?.trip;
    if (t) {
      let i = 0; while (i < t.cum.length && t.cum[i] <= t.s) i++;
      g.beginPath(); g.moveTo(pose.x, pose.z);
      for (let j = i * 2; j < t.xz.length; j += 2) g.lineTo(t.xz[j], t.xz[j + 1]);
      g.lineWidth = 9 / k; g.strokeStyle = '#0b3d91'; g.stroke(); g.lineWidth = 5.5 / k; g.strokeStyle = '#4a90ff'; g.stroke();
      const n = t.xz.length; g.beginPath(); g.arc(t.xz[n - 2], t.xz[n - 1], 6 / k, 0, 2 * Math.PI);
      g.fillStyle = '#e53935'; g.fill(); g.lineWidth = 2 / k; g.strokeStyle = '#fff'; g.stroke();
    } else if (route?.ahead?.length >= 2) {
      if (routeLine(g, route.ahead, 0, k)) { g.lineWidth = 4 / k; g.strokeStyle = '#e0a800'; g.stroke(); }
    }
    g.restore();
    return true;
  }
  return { draw };
}
