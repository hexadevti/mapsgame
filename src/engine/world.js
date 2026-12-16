// Mundo em blocos: escolhe quais tiles mostrar (quadtree por distância à câmera), pede aos workers,
// cria as malhas e descarta o que ficou longe. Nada de malha gigante: cada bloco é independente,
// o three descarta (frustum) os que estão fora da vista e o nível de detalhe cai com a distância.
//
// Coordenadas do mundo: metros a partir da origem escolhida; x = leste, y = altura, z = sul.

import * as THREE from 'three';
import { tag } from '../debug/inspect.js';
import { makeTreeGeometries, makePlantGeometries, coloredGeometry } from './plantgeo.js';
import { unpackKind, TREE } from './biome.js';

const C = 40075016.686;
const DEG = Math.PI / 180;
const MIN_Z = 12, MAX_Z = 16;
const SPLIT = 1.25;          // divide o tile quando a câmera está a menos de SPLIT × (tamanho) dele
// ...menos o último degrau (z15 → z16, o bloco com vias em 3D, prédios completos, árvores, postes e carros): só
// quando a câmera está a menos de SPLIT_MAX × (tamanho do z15) dele, ~900 m em São Paulo (era 1.25: ~1,4 km, o
// dobro de área). Além disso fica o z15 (vias pintadas no chão, prédios simples), que de longe parece igual.
// ?lod16=1.25 volta ao alcance antigo. Os pontos de interesse (world.hot) continuam com SPLIT.
const SPLIT_MAX = (() => { const v = typeof location === 'undefined' ? NaN : parseFloat(new URLSearchParams(location.search).get('lod16')); return v > 0 ? v : 0.8; })();
const HOT_K = 3;             // um ponto de interesse (world.hot) pesa como a câmera HOT_K× mais longe: detalhe máximo até ~450 m dele
const MAX_CACHED = 80;      // blocos guardados (visíveis ou não) antes de descartar os mais antigos
const BUILD_BUDGET_MS = 6;   // tempo por quadro para transformar blocos recebidos em malhas
const PUMP_MAX = 2;          // e no máximo isso de blocos por quadro (z16 conta 2)
const STALL_MS = 20000;      // bloco montando há mais que isso: avisa na tela
const HUNG_MS = 180000;      // e há mais que isso: o worker é dado como travado e reiniciado

const key = (z, x, y) => `${z}/${x}/${y}`;
// compara chaves de ordem de carga ([trecho, desempate, substituto/detalhe, bloco]) em ordem lexicográfica
const cmpOrder = (a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);

/** Tronco da mata (instanciado: x/z = grossura, y = altura do fuste; unidades: altura 1, raio 0,24 no pé do
 *  fuste): fuste de 6 lados que afina para cima, pé alargado e 5 raízes em aba saindo da base, rentes ao chão.
 *  Faces chapadas (baixo-poli), viradas para fora. */
function trunkGeometry() {
  const P = [], N = 6, TAU = Math.PI * 2;
  const tri = (a, b, c, out) => {          // out = direção para fora: acerta o sentido da face
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) P.push(...a, ...c, ...b); else P.push(...a, ...b, ...c);
  };
  const ring = [[0.4, 0], [0.25, 0.08], [0.16, 1]];   // (raio, altura): pé alargado e fuste
  for (let r = 0; r < ring.length - 1; r++) for (let s = 0; s < N; s++) {
    const a0 = (s / N) * TAU, a1 = ((s + 1) / N) * TAU, am = (a0 + a1) / 2, [r0, y0] = ring[r], [r1, y1] = ring[r + 1];
    const p = (rr, a, y) => [rr * Math.cos(a), y, rr * Math.sin(a)], out = [Math.cos(am), 0, Math.sin(am)];
    tri(p(r0, a0, y0), p(r0, a1, y0), p(r1, a1, y1), out);
    tri(p(r0, a0, y0), p(r1, a1, y1), p(r1, a0, y1), out);
  }
  // raízes: aba fina que sai do pé e desce até o chão, comprimentos alternados
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * TAU + 0.35 * (k % 2), c = Math.cos(a), s = Math.sin(a), R = k % 2 ? 0.7 : 0.95, w = 0.06;
    const o = [-s * w, 0, c * w], top = [0.22 * c, 0.09, 0.22 * s], tip = [R * c, -0.01, R * s], foot = [0.22 * c, -0.01, 0.22 * s];
    const add = (q, f) => [q[0] + o[0] * f, q[1], q[2] + o[2] * f];
    const T1 = add(top, 1), T2 = add(top, -1), F1 = add(foot, 1), F2 = add(foot, -1);
    tri(F1, tip, T1, o); tri(F2, T2, tip, [-o[0], 0, -o[2]]);                        // os dois lados da aba
    tri(T1, tip, T2, [c * 0.09, R - 0.22, s * 0.09]);                                 // a crista (de cima)
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.computeVertexNormals();
  return g;
}

export class World {
  constructor(scene, renderer) {
    this.root = new THREE.Group();
    scene.add(this.root);
    this.renderer = renderer;
    this.chunks = new Map();     // key -> chunk
    this.arrived = [];           // respostas dos workers esperando virar malha
    this.visible = new Set();
    this.hot = [];               // [{ x, z }] pontos além da câmera que também pedem blocos detalhados (life.js: caminho do veículo acompanhado)
    this.reqId = 0;
    this.pending = new Map();    // id -> { resolve, reject } (consultas de altura)
    this.generation = 0;
    this.stats = { requested: 0, built: 0, failed: 0, disk: 0 };
    this.changed = false;        // conjunto visível mudou (para refazer sombra)

    const n = Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
    this.events = [];            // [{ t, kind, text }] problemas recentes (ver health())
    this.workers = Array.from({ length: n }, (_, i) => this.makeWorker(i));

    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.aniso = aniso;
    this.matRoad = new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.matBld = new THREE.MeshLambertMaterial({ vertexColors: true });
    // sombra pelas faces de trás (objetos fechados): a sombra nasce colada na base, sem margem de bias
    this.matBld.shadowSide = THREE.BackSide;
    // camada "Reflexos" (layers/atmosphere.js): janelas nas paredes dos prédios; água pintada no chão e nas áreas vetoriais
    this.matBld.defines = { A_WINDOWS: 1 };
    this.matRoad.defines = { A_WATER: 1, A_GRASS: 1, A_ASPHALT: 1 };
    // água com superfície plana no nível da margem (engine/water.js); reflexos pela camada "Reflexos na água"
    this.matWater = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.matWater.defines = { A_WATER: 1, A_WATER_FLAT: 1 };
    // pontes, pilares, muros e emboques (camada "Ruas realistas"): projetam sombra
    this.matStruct = new THREE.MeshLambertMaterial({ vertexColors: true });
    // calçada: decalque do chão — desenhada logo depois dele e sem gravar profundidade, para tudo o mais ficar por cima
    this.matWalk = new THREE.MeshLambertMaterial({ vertexColors: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    // camada "Mapa das vias" (depuração): eixos do dado de origem, sempre por cima do 3D
    this.matDbg = new THREE.MeshBasicMaterial({ vertexColors: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide, transparent: true, opacity: 0.9 });
    this.opts = { realRoads: false, riverBeds: false, estHeights: false, overture: false, satVeg: false, satGround: false, airports: false, roadMap: false, roadSkip: '', life: false, lifeZ: 16, parking: false, lighting: false, sidewalk: false, archi: null,
      disk: typeof location === 'undefined' || !new URLSearchParams(location.search).has('nodisk') }; // blocos montados em disco (?nodisk desliga)
    // manta das copas (vegetação pela foto de satélite): facetada, cor por vértice
    this.matCanopy = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.matCanopy.defines = { A_CANOPY: 1 };
    this.matTrunk = new THREE.MeshLambertMaterial({ color: new THREE.Color().setRGB(0.17, 0.11, 0.07) });
    this.trunkGeo = trunkGeometry();
    this.matTree = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.matTree.shadowSide = THREE.BackSide;
    // espécies de árvore e de planta baixa por bioma (engine/biome.js, modelos em engine/plantgeo.js)
    ({ geos: this.treeGeos, crownR: this.crownR } = makeTreeGeometries());
    this.plantGeos = makePlantGeometries();
    this.shrubGeo = this.plantGeos[0];
    this.gardenGeo = makeGardenGeometries(this.shrubGeo); // jardim na frente dos lotes (camada "Calçada"), por tipo (GARDEN)
    // sombra de contato no pé das árvores (escurece o chão por multiplicação; só nos blocos perto)
    this.aoGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.matAO = makeContactMaterial();
  }

  /** Liga/desliga a construção de um tipo de via (camadas "Tipos de via"); roadSkip = tipos desligados, em ordem */
  setRoadType(cat, on) {
    const off = new Set(this.opts.roadSkip ? this.opts.roadSkip.split(',') : []);
    if (on) off.delete(cat); else off.add(cat);
    this.setOption('roadSkip', [...off].sort().join(','));
  }
  /** Muda uma opção dos blocos; os blocos z16 são refeitos aos poucos (os atuais ficam na tela até lá). */
  setOption(k, v) {
    if (this.opts[k] === v) return;
    const old = this.opts;
    this.opts = { ...this.opts, [k]: v };
    // rede do trânsito (life): só os blocos que ganham ou perdem a rede são refeitos
    if (k === 'lifeZ') {
      if (old.life) for (const c of this.chunks.values()) if (c.z >= Math.min(old.lifeZ, v) && c.z < Math.max(old.lifeZ, v)) c.stale = true;
      return;
    }
    // calçada: é uma malha só dela (decalque do chão), então desligar é só esconder e religar é só mostrar;
    // só é refeito o bloco que foi montado sem ela
    // (o chão dos quarteirões e o jardim vêm com ela: os blocos z14+ são refeitos)
    if (k === 'sidewalk') {
      for (const c of this.chunks.values()) {
        if (c.walk) c.walk.visible = v;
        if (c.z >= 14) c.stale = true;
      }
      this.changed = true;
      return;
    }
    for (const c of this.chunks.values()) if (k === 'riverBeds' || k === 'estHeights' || k === 'archi' || k === 'overture' || k === 'satVeg' || k === 'satGround' || k === 'airports' || k === 'roadSkip' || c.z === MAX_Z || (k === 'life' && c.z >= this.opts.lifeZ)) c.stale = true; // leito dos rios muda o relevo, e a altura estimada os prédios, de todos os níveis
  }
  /** opções que valem para o bloco z (a rede do trânsito só até o zoom mínimo dela): o que vai para o worker e para a chave do disco */
  optsFor(z) {
    const { lifeZ, ...o } = this.opts;
    if (o.life && z < lifeZ) o.life = false;
    o.blockGround = o.sidewalk && z >= 14; // chão dos quarteirões (camada "Calçada") de z14 em diante
    if (z < MAX_Z) o.parking = o.lighting = o.sidewalk = false; // carros estacionados, postes e calçada só no bloco detalhado
    return o;
  }

  // ------------------------------------------------------------ projeção
  setOrigin(lng, lat) {
    this.clear();
    this.generation++;
    this.lng0 = lng; this.lat0 = lat;
    this.mx0 = (lng + 180) / 360;
    this.my0 = (1 - Math.log(Math.tan(lat * DEG) + 1 / Math.cos(lat * DEG)) / Math.PI) / 2;
    this.K = C * Math.cos(lat * DEG); // metros por unidade de Mercator na latitude da origem
  }
  fromLngLat(lng, lat) {
    const my = (1 - Math.log(Math.tan(lat * DEG) + 1 / Math.cos(lat * DEG)) / Math.PI) / 2;
    return { x: ((lng + 180) / 360 - this.mx0) * this.K, z: (my - this.my0) * this.K };
  }
  toLngLat(x, z) {
    const mx = x / this.K + this.mx0, my = z / this.K + this.my0;
    return { lng: mx * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) / DEG };
  }
  tileBox(z, x, y) {
    const n = 2 ** z, S = this.K / n;
    return { x0: (x / n - this.mx0) * this.K, z0: (y / n - this.my0) * this.K, S };
  }

  // ------------------------------------------------------------ workers
  makeWorker(i) {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => this.onMessage(e.data);
    w.onerror = (e) => { console.error('[worker]', e.message); this.restartWorker(w, `um montador de blocos quebrou (${e.message || 'erro'})`); };
    w.onmessageerror = () => this.note('fail', 'resposta ilegível de um montador de blocos');
    w.busy = 0; w.slot = i;
    return w;
  }
  /** Troca um worker quebrado ou travado por um novo; os blocos que estavam com ele voltam para a fila. */
  restartWorker(w, why) {
    if (this.workers[w.slot] !== w) return; // já trocado
    this.note('worker', `${why} — reiniciado`);
    try { w.terminate(); } catch { /* já morto */ }
    for (const [id, c] of this.byId ?? []) {
      if (c.worker !== w) continue;
      this.byId.delete(id);
      c.loading = false;
      if (c.state !== 'ready') { c.state = 'failed'; c.retryAt = performance.now() + 500; }
    }
    this.workers[w.slot] = this.makeWorker(w.slot);
  }
  note(kind, text) {
    const now = performance.now();
    this.events.push({ t: now, kind, text });
    while (this.events.length > 50 || (this.events.length && now - this.events[0].t > 60000)) this.events.shift();
  }
  /**
   * Situação da carga para a interface: null se está tudo andando, senão { level: 'warn' | 'error', text }.
   * Olha: conexão, worker reiniciado, bloco montando há muito tempo, blocos que falharam, dados de rede que faltaram.
   */
  health() {
    const now = performance.now(), recent = (kind, ms) => this.events.filter((e) => e.kind === kind && now - e.t < ms);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return { level: 'error', text: 'Sem conexão com a internet — os blocos novos não carregam' };
    const wk = recent('worker', 15000);
    if (wk.length) return { level: 'error', text: wk[wk.length - 1].text };
    // bloco preso: montando há mais de STALL_MS. Passou de HUNG_MS, o worker é dado como travado e reiniciado
    // conta do momento em que o worker COMEÇOU o bloco (mensagem 'stage'), não do pedido: o que espera na fila
    // atrás de outro não está lento
    let oldest = null;
    for (const c of this.byId?.values() ?? []) if (c.startAt && (!oldest || c.startAt < oldest.startAt)) oldest = c;
    const age = oldest ? Math.round((now - oldest.startAt) / 1000) : 0;
    if (oldest && now - oldest.startAt > HUNG_MS) { this.restartWorker(oldest.worker, `bloco ${oldest.key} parado há ${age} s em ${oldest.stage}`); return this.health(); }
    const fails = recent('fail', 10000);
    if (fails.length) return { level: 'error', text: `Falha ao montar ${fails.length} bloco(s): ${fails[fails.length - 1].text} — tentando de novo` };
    if (oldest && now - oldest.startAt > STALL_MS) return { level: 'warn', text: `Montagem lenta: bloco ${oldest.key} há ${age} s (${oldest.stage}${oldest.stage === 'modelo de ruas' ? ' — o tile z14 inteiro é montado uma vez, depois os vizinhos saem rápido' : ''})` };
    const soft = recent('soft', 15000);
    if (soft.length) return { level: 'warn', text: `Dados da rede faltaram em ${soft.length} bloco(s) — montados incompletos (sem esses dados)` };
    return null;
  }
  /** o bloco deste nível monta a malha de ruas com o modelo do tile z14 (ver buildChunk no worker) */
  needsModel(z) {
    const o = this.opts;
    return !!o.realRoads && (z === MAX_Z || (!!o.life && z >= o.lifeZ));
  }
  workerFor(z, x, y, alt = 0) {
    // irmãos do mesmo tile vetorial z14 vão para o mesmo worker: o modelo de ruas do tile (~150 MB) é montado
    // e guardado num worker só. Em grade (x + 2y): tiles vizinhos caem em workers diferentes.
    const s = Math.max(0, z - 14);
    return this.workers[((x >> s) + 2 * (y >> s) + alt) % this.workers.length];
  }
  onMessage(msg) {
    if (msg.type === 'height') {
      const p = this.pending.get(msg.id); this.pending.delete(msg.id);
      if (p) msg.ok ? p.resolve(msg.h) : p.reject(new Error(msg.error));
      return;
    }
    const c = this.byId?.get(msg.id);
    if (!c) { msg.tex?.close?.(); return; }
    if (msg.type === 'stage') { c.startAt ||= performance.now(); c.stage = msg.stage; return; }
    this.byId.delete(msg.id);
    c.worker.busy--;
    c.loading = false; c.reqAt = c.startAt = 0;
    if (msg.disk) this.stats.disk++;
    if (!msg.ok) {
      console.warn('[bloco]', c.key, msg.error);
      this.note('fail', `${c.key}: ${String(msg.error).split('\n')[0].slice(0, 120)}`);
      if (c.state === 'ready') return; // refazendo: fica o que já estava
      c.state = 'failed'; c.retryAt = performance.now() + 4000; this.stats.failed++;
      return;
    }
    if (msg.soft) this.note('soft', c.key);
    this.arrived.push({ c, msg });
  }
  queryHeight(lng, lat) {
    const id = ++this.reqId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.workers[0].postMessage({ type: 'height', id, lng, lat });
    });
  }

  // ------------------------------------------------------------ quadtree
  update(cam, groundY, heading = null, pitch = null, camera = null) {
    if (this.K == null) return;
    const now = performance.now();
    // o que a câmera enxerga: só isso é montado enquanto faltar bloco na tela; o resto (atrás e aos lados) espera
    // a vista ficar completa. Sem câmera (ferramentas), tudo conta como à vista.
    let inView = () => true;
    if (camera) {
      const fr = (this.frustum ??= new THREE.Frustum()), m4 = (this.viewM ??= new THREE.Matrix4()), bx = (this.viewBox ??= new THREE.Box3());
      fr.setFromProjectionMatrix(m4.copy(camera.matrixWorld).invert().premultiply(camera.projectionMatrix));
      inView = (b) => {
        bx.min.set(b.x0, groundY - 400, b.z0); bx.max.set(b.x0 + b.S, groundY + 600, b.z0 + b.S);
        if (fr.intersectsBox(bx)) return true;
        for (const h of this.hot) if (Math.hypot(Math.max(b.x0 - h.x, 0, h.x - (b.x0 + b.S)), Math.max(b.z0 - h.z, 0, h.z - (b.z0 + b.S))) < 300) return true; // veículo acompanhado
        return false;
      };
    }
    const cx = cam.x, cz = cam.z, hy = Math.max(0, cam.y - groundY);
    // ordem de carga: do centro da visão para fora. O centro é o ponto do chão no meio da tela (o raio
    // central da câmera); com a câmera quase horizontal ele é limitado a uma distância razoável.
    // Prioridade = distância do bloco a esse ponto, com peso maior para o que fica atrás da câmera
    // (fora da tela), para a vista encher antes do que não se vê.
    const fx = heading == null ? 0 : Math.sin(heading * Math.PI / 180), fz = heading == null ? 0 : -Math.cos(heading * Math.PI / 180);
    let lookD = 0;
    if (heading != null) {
      const down = -(pitch ?? -35) * Math.PI / 180, far = Math.max(600, hy * 6);
      lookD = down > 0.01 ? Math.min(far, hy / Math.tan(down)) : far;
    }
    const px = cx + fx * lookD, pz = cz + fz * lookD;
    const prio = (b) => {
      const d = Math.hypot(Math.max(b.x0 - px, 0, px - (b.x0 + b.S)), Math.max(b.z0 - pz, 0, pz - (b.z0 + b.S)));
      const ox = b.x0 + b.S / 2 - cx, oz = b.z0 + b.S / 2 - cz, l = Math.hypot(ox, oz);
      if (heading == null || l < b.S * 0.75) return d; // bloco em volta da câmera
      return d * (1 + 0.6 * Math.max(0, -(ox * fx + oz * fz) / l)); // atrás da câmera: até 1,6×
    };
    // ordem por trecho: o trecho é o bloco z15 (≈1 km). Os blocos de um trecho vêm juntos, do centro da visão
    // para fora; cada bloco chega do worker COMPLETO (prédios, ruas, árvores, iluminação numa resposta só) e só
    // aparece assim — não há versão simplificada antes. Bloco grosso (z<15) é o próprio trecho.
    // Chave: [prioridade do trecho, distância do centro do trecho (desempate entre trechos), prioridade do bloco]
    const order = (z, x, y) => {
      const own = this.tileBox(z, x, y);
      const g = z === MAX_Z ? this.tileBox(z - 1, x >> 1, y >> 1) : own;
      return [prio(g), Math.hypot(g.x0 + g.S / 2 - px, g.z0 + g.S / 2 - pz), prio(own)];
    };
    this.camXZ = [cx, cz, order];
    const wantLeaves = [];
    const touched = new Set();
    const self = this;

    // devolve { list, complete } — blocos prontos que cobrem este nó
    function visit(z, x, y) {
      const k = key(z, x, y);
      touched.add(k);
      const b = self.tileBox(z, x, y);
      const dx = Math.max(b.x0 - cx, 0, cx - (b.x0 + b.S)), dz = Math.max(b.z0 - cz, 0, cz - (b.z0 + b.S));
      let dist = Math.hypot(dx, dz, hy);
      const f = z === MAX_Z - 1 ? SPLIT_MAX : SPLIT;
      let split = dist < f * b.S;
      // pontos de interesse fora da câmera (o caminho do veículo acompanhado): detalham um corredor estreito em volta
      for (const h of self.hot) {
        const d = HOT_K * Math.hypot(Math.max(b.x0 - h.x, 0, h.x - (b.x0 + b.S)), Math.max(b.z0 - h.z, 0, h.z - (b.z0 + b.S)));
        if (d < dist) dist = d;
        if (d < SPLIT * b.S) split = true;
      }
      const c = self.chunks.get(k);
      if (z < MAX_Z && split) {
        const parts = [visit(z + 1, 2 * x, 2 * y), visit(z + 1, 2 * x + 1, 2 * y), visit(z + 1, 2 * x, 2 * y + 1), visit(z + 1, 2 * x + 1, 2 * y + 1)];
        if (parts.every((p) => p.complete)) return { list: parts.flatMap((p) => p.list), complete: true };
        if (c?.state === 'ready') return { list: [c], complete: true };
        return { list: parts.flatMap((p) => p.list), complete: false };
      }
      wantLeaves.push({ z, x, y, k, dist, pri: order(z, x, y), view: inView(b) });
      if (c?.state === 'ready') return { list: [c], complete: true };
      // afastando: os 4 filhos ainda prontos cobrem enquanto este carrega
      const kids = [[2 * x, 2 * y], [2 * x + 1, 2 * y], [2 * x, 2 * y + 1], [2 * x + 1, 2 * y + 1]].map(([a, bb]) => self.chunks.get(key(z + 1, a, bb)));
      if (kids.every((q) => q?.state === 'ready')) { kids.forEach((q) => touched.add(q.key)); return { list: kids, complete: true }; }
      return { list: [], complete: false };
    }

    // raízes: 3×3 tiles z12 em volta da câmera (~27 km de lado)
    const n = 2 ** MIN_Z;
    const mx = cx / this.K + this.mx0, my = cz / this.K + this.my0;
    const rx = Math.floor(mx * n), ry = Math.floor(my * n);
    const show = [];
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const y = ry + j;
        if (y < 0 || y >= n) continue;
        show.push(...visit(MIN_Z, (rx + i + n) % n, y).list);
      }
    }

    // visibilidade
    const nextVis = new Set(show);
    for (const c of this.visible) if (!nextVis.has(c)) { c.group.visible = false; this.changed = true; }
    for (const c of nextVis) { if (!c.group.visible) { c.group.visible = true; this.changed = true; } c.used = now; }
    this.visible = nextVis;
    // o centro da visão já tem bloco pronto na tela (app.js libera o quadro de carga com isso)
    this.centerReady = [...nextVis].some((c) => { const b = c.box; return px >= b.x0 && px < b.x0 + b.S && pz >= b.z0 && pz < b.z0 + b.S; });
    for (const k of touched) { const c = this.chunks.get(k); if (c) c.used = now; }

    // pedidos: os que faltam, mais perto primeiro (fora da vista conta como mais longe)
    const missing = wantLeaves.filter((l) => {
      const c = this.chunks.get(l.k);
      return !c || (c.state === 'failed' && now > c.retryAt) || (c.stale && c.state === 'ready' && !c.loading);
    });
    missing.sort((a, b) => (b.view - a.view) || cmpOrder(a.pri, b.pri));
    // enquanto houver bloco da vista faltando ou em montagem, nada de fora da vista é pedido: os workers ficam
    // inteiros para a tela. Vista completa → segue com o entorno, do centro para fora.
    const viewPending = wantLeaves.some((l) => { if (!l.view) return false; const c = this.chunks.get(l.k); return !c || c.loading || c.state !== 'ready'; });
    if (viewPending) { let n = 0; while (n < missing.length && missing[n].view) n++; missing.length = n; }
    this.missing = missing.length;
    this.nearMissing = wantLeaves.filter((l) => l.view && l.z >= 15 && this.chunks.get(l.k)?.state !== 'ready').length;
    // só a frente da fila: um bloco longe não pula na frente de um perto. Se o worker preferido (o que já tem
    // o tile vetorial decodificado) estiver ocupado, o bloco perto vai para outro worker livre.
    // A janela é larga (6 por worker) para worker nenhum ficar parado quando a frente da fila é toda de um tile
    // z14 só (zoom fechado): os livres adiantam os blocos seguintes.
    const ahead = this.workers.length * 6;
    for (let i = 0; i < missing.length && i < ahead; i++) {
      const l = missing[i];
      // bloco que usa o modelo de ruas do tile z14 vai para o worker dono do tile ou para UM reserva: o modelo
      // (segundos de CPU, centenas de MB) fica em no máximo dois workers. Os outros blocos vão para o mais livre.
      let w = this.workerFor(l.z, l.x, l.y);
      if (w.busy >= 2) {
        w = this.needsModel(l.z) ? this.workerFor(l.z, l.x, l.y, 1) : this.workers.reduce((a, b) => (b.busy < a.busy ? b : a));
        if (w.busy >= 2) continue;
      }
      this.request(l, w);
    }

    this.evict(touched);
  }

  request(l, w) {
    const b = this.tileBox(l.z, l.x, l.y);
    const id = ++this.reqId;
    let c = this.chunks.get(l.k);
    if (!c) {
      c = { key: l.k, z: l.z, x: l.x, y: l.y, box: b, group: new THREE.Group(), state: 'loading', used: performance.now() };
      c.group.visible = false;
      c.group.position.set(b.x0, 0, b.z0);
      this.chunks.set(l.k, c);
    }
    if (c.state !== 'ready') c.state = 'loading';
    c.loading = true; c.stale = false; c.worker = w; c.gen = this.generation; c.reqAt = performance.now(); c.startAt = 0; c.stage = 'na fila';
    (this.byId ??= new Map()).set(id, c);
    w.busy++;
    this.stats.requested++;
    const opts = this.optsFor(l.z);
    c.reqWalk = opts.sidewalk; // o bloco pedido vem com a calçada? (ver setOption)
    w.postMessage({ type: 'chunk', id, z: l.z, x: l.x, y: l.y, S: b.S, opts });
  }

  /** ainda chegando blocos (faltam pedidos ou respostas esperando virar malha)? */
  get loading() { return this.missing > 0 || this.arrived.length > 0; }

  // transforma respostas em malhas, com limite de tempo por quadro
  pump() {
    const t0 = performance.now();
    if (this.arrived.length > 1 && this.camXZ) { // monta primeiro o que está mais perto da vista
      const order = this.camXZ[2], o = new Map();
      for (const { c } of this.arrived) o.set(c, order(c.z, c.x, c.y));
      this.arrived.sort((a, b) => cmpOrder(o.get(a.c), o.get(b.c)));
    }
    // além do tempo, no máximo PUMP_MAX "pesos" por quadro (bloco z16 pesa 2): cada bloco montado manda a textura
    // do chão (até 1024² com mipmaps) para a GPU já aqui, e vários no mesmo quadro davam picos de 80 ms de GPU
    let load = 0;
    while (this.arrived.length && load < PUMP_MAX && performance.now() - t0 < BUILD_BUDGET_MS) {
      const { c, msg } = this.arrived.shift();
      if (c.gen !== this.generation || this.chunks.get(c.key) !== c) { msg.tex?.close?.(); continue; }
      this.buildMeshes(c, msg);
      load += c.z === MAX_Z ? 2 : 1;
    }
  }

  buildMeshes(c, msg) {
    const g = c.group;
    g.userData.chunk = c.key;
    if (g.children.length) { // bloco refeito: troca as malhas antigas
      for (const o of [...g.children]) { this.disposeObj(o); g.remove(o); }
      c.bld = c.ground = c.walk = null;
    }
    c.walkOpt = c.reqWalk;
    const geo = (o) => {
      const bg = new THREE.BufferGeometry();
      bg.setAttribute('position', new THREE.BufferAttribute(o.pos, 3));
      bg.setAttribute('normal', new THREE.BufferAttribute(o.nrm, 3));
      if (o.col) bg.setAttribute('color', new THREE.BufferAttribute(o.col, 3));
      if (o.uv) bg.setAttribute('uv', new THREE.BufferAttribute(o.uv, 2));
      if (o.win) bg.setAttribute('aWin', new THREE.BufferAttribute(o.win, 4));
      if (o.arc) bg.setAttribute('aArc', new THREE.BufferAttribute(o.arc, 4));
      bg.setIndex(new THREE.BufferAttribute(o.idx, 1));
      return bg;
    };
    const tex = new THREE.Texture(msg.tex);
    tex.flipY = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.aniso;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    this.renderer.initTexture(tex); // sobe para a GPU agora (um bloco por vez, ver pump), não no quadro em que o bloco aparece
    const groundMat = new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide, alphaTest: msg.holes ? 0.5 : 0 });
    groundMat.defines = { A_WATER: 1, A_GRASS: 1 };
    const ground = new THREE.Mesh(geo(msg.ground), groundMat);
    ground.receiveShadow = true;
    ground.userData.ground = true;
    ground.renderOrder = -2;
    tag(ground, 'ground', msg.ground);
    g.add(ground);
    c.N = msg.N; c.S = msg.S; c.heights = msg.ground.pos;
    c.net = msg.net || null; // camada "Vida" (life/life.js)
    c.parked = msg.parked || null; // camada "Carros estacionados" (life/parked.js)
    c.walls = msg.walls || null; c.trees = msg.trees || null; c.trunks = msg.trunks || null; c.shrubs = msg.shrubs || null; c.garden = msg.garden || null; // prédios, muros, árvores e plantas: colisão do modo dirigir livre (life/sim.js)
    c.lights = msg.lights || null; c.wires = msg.wires || null; // camada "Iluminação pública" (layers/lighting.js)
    c.ground = ground;
    if (msg.walk) {
      const w = new THREE.Mesh(geo(msg.walk), this.matWalk);
      w.receiveShadow = true; w.renderOrder = -1;
      w.visible = this.opts.sidewalk; // montada com a camada ligada, mas desligada no meio do caminho
      tag(w, 'walk', msg.walk);
      g.add(w); c.walk = w;
    }
    if (msg.lot) { // chão dos lotes da frente (engine/lots.js): entrada de carro, caminho, gramado, canteiros
      const w = new THREE.Mesh(geo(msg.lot), this.matWalk);
      w.receiveShadow = true; w.renderOrder = -1;
      tag(w, 'lot', msg.lot);
      g.add(w);
    }
    if (msg.roads) {
      const r = new THREE.Mesh(geo(msg.roads), this.matRoad);
      r.receiveShadow = true;
      tag(r, 'roads', msg.roads);
      g.add(r);
    }
    if (msg.struct) {
      const s = new THREE.Mesh(geo(msg.struct), this.matStruct);
      s.castShadow = true; s.receiveShadow = true;
      tag(s, 'struct', msg.struct);
      g.add(s);
    }
    if (msg.dbg) {
      const dg = new THREE.Mesh(geo(msg.dbg), this.matDbg);
      dg.renderOrder = 999;
      tag(dg, 'roadmap', msg.dbg);
      g.add(dg);
    }
    if (msg.water) {
      const w = new THREE.Mesh(geo(msg.water), this.matWater);
      w.receiveShadow = true;
      tag(w, 'water', msg.water);
      g.add(w);
    }
    if (msg.blds) {   // prédios em pedaços (ver result.blds no worker); os baixos dos blocos longe não fazem sombra
      c.bld = [];
      for (const o of msg.blds) {
        const b = new THREE.Mesh(geo(o), this.matBld);
        b.castShadow = o.cast; b.receiveShadow = true;
        b.userData.solid = true;
        tag(b, 'bld', o);
        g.add(b);
        c.bld.push(b);
      }
    }
    if (msg.canopy) {
      const cg = geo(msg.canopy);
      cg.setAttribute('aCanH', new THREE.BufferAttribute(msg.canopy.ah, 1));
      const cp = new THREE.Mesh(cg, this.matCanopy);
      cp.castShadow = true; cp.receiveShadow = true;
      tag(cp, 'canopy', msg.canopy);
      g.add(cp);
    }
    if (msg.trunks) {
      const t = msg.trunks, n = t.length / 5, mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
      const im = new THREE.InstancedMesh(this.trunkGeo, this.matTrunk, n);
      // leve inclinação (2–7°, para um lado qualquer) e giro em volta do eixo (raízes variam), sorteados pela posição
      const qy = new THREE.Quaternion(), ax = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
      const rnd = (a, b) => { const v = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453; return v - Math.floor(v); };
      for (let i = 0; i < n; i++) {
        const k = i * 5, u1 = rnd(t[k], t[k + 2]), u2 = rnd(t[k + 2] + 3.1, t[k] - 7.7), u3 = rnd(t[k] + 11.3, t[k + 2] + 5.9);
        ax.set(Math.cos(u1 * 6.2832), 0, Math.sin(u1 * 6.2832));
        q.setFromAxisAngle(ax, 0.035 + 0.085 * u2).multiply(qy.setFromAxisAngle(Y, u3 * 6.2832));
        im.setMatrixAt(i, mtx.compose(p.set(t[k], t[k + 1], t[k + 2]), q, s.set(t[k + 4], t[k + 3], t[k + 4])));
      }
      im.computeBoundingSphere();
      im.castShadow = true; im.receiveShadow = true;
      tag(im, 'trunks');
      g.add(im);
    }
    // árvores e plantas baixas: [x, y, z, escala, espécie + variação] (engine/biome.js/packKind); uma malha
    // instanciada por espécie presente no bloco
    const byKind = (t, nk) => {
      const n = t.length / 5, cnt = new Array(nk).fill(0), kv = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) { const [k, v] = unpackKind(t[i * 5 + 4]); const kk = Math.min(nk - 1, Math.max(0, k)); kv[i * 2] = kk; kv[i * 2 + 1] = v; cnt[kk]++; }
      return { n, cnt, kv };
    };
    if (msg.trees) {
      const t = msg.trees, { n, cnt, kv } = byKind(t, this.treeGeos.length);
      const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
      const up = new THREE.Vector3(0, 1, 0);
      for (let kind = 0; kind < cnt.length; kind++) {
        if (!cnt[kind]) continue;
        const im = new THREE.InstancedMesh(this.treeGeos[kind], this.matTree, cnt[kind]);
        const flower = kind === TREE.IPE_PINK || kind === TREE.IPE_YELLOW || kind === TREE.JACARANDA;
        let j = 0;
        for (let i = 0; i < n; i++) {
          if (kv[i * 2] !== kind) continue;
          const k = i * 5, sc = Math.min(1.4, t[k + 3]), v = kv[i * 2 + 1];
          q.setFromAxisAngle(up, v * Math.PI * 2);
          s.set(sc, sc * (0.88 + v * 0.27), sc);
          p.set(t[k], t[k + 1], t[k + 2]);
          im.setMatrixAt(j, mtx.compose(p, q, s));
          // variação de tom entre indivíduos (as floridas variam menos: a cor da flor é a marca da espécie)
          if (flower) col.setRGB(0.92 + v * 0.12, 0.92 + (1 - v) * 0.1, 0.92 + v * 0.08);
          else col.setRGB(0.85 + v * 0.25, 0.9 + (1 - v) * 0.15, 0.8 + v * 0.1);
          im.setColorAt(j++, col);
        }
        im.computeBoundingSphere();
        im.castShadow = true; im.receiveShadow = true;
        tag(im, 'trees');
        g.add(im);
      }
      if (c.z >= 15) {
        const ao = new THREE.InstancedMesh(this.aoGeo, this.matAO, n);
        for (let i = 0; i < n; i++) {
          const k = i * 5, sc = Math.min(1.4, t[k + 3]) * this.crownR[kv[i * 2]] * 2.7;
          p.set(t[k], t[k + 1] + 0.06, t[k + 2]); s.set(sc, 1, sc); q.identity();
          ao.setMatrixAt(i, mtx.compose(p, q, s));
        }
        ao.computeBoundingSphere();
        ao.renderOrder = 1;
        tag(ao, 'treeao');
        g.add(ao);
      }
    }
    if (msg.shrubs) {   // plantas baixas: chão livre ("Gramados pela foto"), canteiros, moitas e sub-bosque das áreas verdes
      const t = msg.shrubs, { n, cnt, kv } = byKind(t, this.plantGeos.length);
      const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
      const up = new THREE.Vector3(0, 1, 0);
      for (let kind = 0; kind < cnt.length; kind++) {
        if (!cnt[kind]) continue;
        const im = new THREE.InstancedMesh(this.plantGeos[kind], this.matTree, cnt[kind]);
        const petals = kind === 1 || kind === 2;   // PLANT.FLOWERS, PLANT.BED: pétalas claras tingidas pela cor da flor
        let j = 0;
        for (let i = 0; i < n; i++) {
          if (kv[i * 2] !== kind) continue;
          const k = i * 5, sc = t[k + 3], v = kv[i * 2 + 1];
          q.setFromAxisAngle(up, v * Math.PI * 2);
          p.set(t[k], t[k + 1], t[k + 2]); s.set(sc * (0.9 + 0.3 * v), sc * (0.75 + 0.45 * v), sc);
          im.setMatrixAt(j, mtx.compose(p, q, s));
          if (petals) col.setRGB(...FLOWERS[Math.floor(v * 977) % FLOWERS.length]);
          else col.setRGB(0.85 + v * 0.3, 0.92 + (1 - v) * 0.15, 0.8 + v * 0.15);
          im.setColorAt(j++, col);
        }
        im.computeBoundingSphere();
        im.receiveShadow = true; // planta baixa: a sombra dela quase não aparece e custaria nas duas cascatas
        im.castShadow = kind === 6 || kind === 7;   // cacto e bananeira são altos
        tag(im, 'shrubs');
        g.add(im);
      }
    }
    if (msg.garden) {   // jardim na frente dos lotes (camada "Calçada"): [x, y, z, tipo, rumo, variação]
      const t = msg.garden, n = t.length / 6, cnt = [0, 0, 0, 0];
      for (let i = 0; i < n; i++) cnt[t[i * 6 + 3]]++;
      const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color(), up = new THREE.Vector3(0, 1, 0);
      for (let kind = 0; kind < 4; kind++) {
        if (!cnt[kind]) continue;
        const im = new THREE.InstancedMesh(this.gardenGeo[kind], this.matTree, cnt[kind]);
        let j = 0;
        for (let i = 0; i < n; i++) {
          const k = i * 6;
          if (t[k + 3] !== kind) continue;
          const v = t[k + 5];
          q.setFromAxisAngle(up, kind === 2 || kind === 3 ? t[k + 4] : v * Math.PI * 2);
          const sc = kind === 0 ? 0.5 + 0.3 * v : kind === 1 ? 0.8 + 0.4 * v : 1;
          s.set(sc, kind === 2 ? 0.85 + 0.3 * v : sc, sc);
          p.set(t[k], t[k + 1], t[k + 2]);
          im.setMatrixAt(j, mtx.compose(p, q, s));
          if (kind === 1) col.setRGB(...FLOWERS[Math.floor(v * FLOWERS.length) % FLOWERS.length]);
          else col.setRGB(0.88 + v * 0.24, 0.92 + (1 - v) * 0.15, 0.85 + v * 0.1);
          im.setColorAt(j++, col);
        }
        im.computeBoundingSphere();
        im.receiveShadow = true; im.castShadow = kind === 2 || kind === 3;
        tag(im, 'garden');
        g.add(im);
      }
    }
    if (!g.parent) this.root.add(g);
    c.state = 'ready';
    this.stats.built++;
    this.changed = true;
  }

  evict(touched) {
    if (this.chunks.size <= MAX_CACHED) return;
    const old = [...this.chunks.values()].filter((c) => !touched.has(c.key) && c.state !== 'loading').sort((a, b) => a.used - b.used);
    let extra = this.chunks.size - MAX_CACHED;
    for (const c of old) {
      if (extra-- <= 0) break;
      this.dispose(c);
    }
  }
  disposeObj(o) {
    if (o.geometry && !this.treeGeos.includes(o.geometry) && !this.plantGeos.includes(o.geometry) && !this.gardenGeo.includes(o.geometry) && o.geometry !== this.aoGeo && o.geometry !== this.trunkGeo) o.geometry.dispose();
    if (o.material && o.material !== this.matRoad && o.material !== this.matWalk && o.material !== this.matBld && o.material !== this.matTree && o.material !== this.matAO && o.material !== this.matStruct && o.material !== this.matDbg && o.material !== this.matWater && o.material !== this.matCanopy && o.material !== this.matTrunk) {
      // a textura do chão é um ImageBitmap do worker: dispose() só solta a cópia da GPU; close() solta a imagem
      // decodificada (4 MB no z16) na hora, sem esperar o GC, que não enxerga essa memória
      o.material.map?.dispose(); o.material.map?.image?.close?.(); o.material.dispose();
    }
    if (o.isInstancedMesh) o.dispose();
  }
  dispose(c) {
    c.group.traverse((o) => this.disposeObj(o));
    this.root.remove(c.group);
    this.chunks.delete(c.key);
    this.visible.delete(c);
  }
  clear() {
    for (const c of [...this.chunks.values()]) this.dispose(c);
    for (const { msg } of this.arrived) msg.tex?.close?.();
    this.arrived = [];
    this.byId = new Map();
    for (const w of this.workers) w.busy = 0;
    this.visible = new Set(); this.hot = [];
  }

  // ------------------------------------------------------------ consultas
  /** Altura do chão (m) no ponto, do bloco pronto mais detalhado; null se nenhum cobre. */
  heightAt(x, z) {
    if (this.K == null) return null;
    // atalho: o último bloco z16 achado (chamado várias vezes por quadro, quase sempre no mesmo bloco)
    const hc = this.hc;
    if (hc && hc.state === 'ready' && this.chunks.get(hc.key) === hc) {
      const b = hc.box;
      if (x >= b.x0 && x < b.x0 + b.S && z >= b.z0 && z < b.z0 + b.S) return sampleHeight(hc, x, z);
    }
    const mx = x / this.K + this.mx0, my = z / this.K + this.my0;
    for (let zz = MAX_Z; zz >= MIN_Z; zz--) {
      const n = 2 ** zz, tx = Math.floor(mx * n), ty = Math.floor(my * n);
      const c = this.chunks.get(key(zz, tx, ty));
      if (!c || c.state !== 'ready') continue;
      if (zz === MAX_Z) this.hc = c;
      return sampleHeight(c, x, z);
    }
    return null;
  }

  /** Objetos atingíveis por raio (chão e prédios dos blocos visíveis). */
  pickables() {
    const out = [];
    for (const c of this.visible) { if (c.ground) out.push(c.ground); if (c.bld) out.push(...c.bld); }
    return out;
  }
}

// altura do chão do bloco c no ponto (x, z) do mundo: triângulo da malha de alturas
function sampleHeight(c, x, z) {
  const N = c.N, d = c.S / N, W = N + 1, P = c.heights;
  let u = (x - c.box.x0) / d, v = (z - c.box.z0) / d;
  u = Math.min(N, Math.max(0, u)); v = Math.min(N, Math.max(0, v));
  const i = Math.min(N - 1, Math.floor(u)), j = Math.min(N - 1, Math.floor(v)), fx = u - i, fy = v - j;
  const h00 = P[(j * W + i) * 3 + 1], h10 = P[(j * W + i + 1) * 3 + 1], h01 = P[((j + 1) * W + i) * 3 + 1], h11 = P[((j + 1) * W + i + 1) * 3 + 1];
  return fx + fy <= 1 ? h00 + fx * (h10 - h00) + fy * (h01 - h00) : h11 + (1 - fx) * (h01 - h11) + (1 - fy) * (h10 - h11);
}

// disco escuro suave: o chão é multiplicado pela cor (branco nas bordas = não muda nada)
function makeContactMaterial() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const x = cv.getContext('2d'), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgb(120,120,120)'); gr.addColorStop(0.25, 'rgb(150,150,150)'); gr.addColorStop(0.7, 'rgb(225,225,225)'); gr.addColorStop(1, 'rgb(255,255,255)');
  x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshBasicMaterial({
    map: tex, transparent: true, premultipliedAlpha: true, blending: THREE.MultiplyBlending,
    depthWrite: false, fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
  });
}

// cor da flor (multiplica a cor do vértice das pétalas, quase branca): rosa, vermelho, amarelo, branco, lilás, laranja
const FLOWERS = [[1, 0.55, 0.72], [0.9, 0.22, 0.24], [1, 0.85, 0.3], [1, 1, 1], [0.7, 0.5, 0.95], [1, 0.6, 0.25]];
/** Peças do jardim, na ordem de GARDEN (engine/sidewalk.js): arbusto, touceira de flores, cerca viva, floreira. */
function makeGardenGeometries(shrub) {
  const leaf = [0.24, 0.42, 0.16], petal = [0.92, 0.92, 0.92];
  const fb = new THREE.IcosahedronGeometry(0.32, 0).toNonIndexed(); fb.scale(1, 0.6, 1); fb.translate(0, 0.18, 0);
  const f1 = new THREE.IcosahedronGeometry(0.16, 0).toNonIndexed(); f1.translate(0.12, 0.36, 0.05);
  const f2 = new THREE.IcosahedronGeometry(0.13, 0).toNonIndexed(); f2.translate(-0.14, 0.33, -0.08);
  const f3 = new THREE.IcosahedronGeometry(0.12, 0).toNonIndexed(); f3.translate(0.02, 0.34, -0.16);
  const flower = coloredGeometry([[fb, leaf], [f1, petal], [f2, petal], [f3, petal]]);
  const hb = new THREE.BoxGeometry(1.05, 0.9, 0.6).toNonIndexed(); hb.translate(0, 0.45, 0);
  const hedge = coloredGeometry([[hb, [0.2, 0.36, 0.14]]]);
  const pb = new THREE.BoxGeometry(1, 0.45, 1).toNonIndexed(); pb.translate(0, 0.225, 0);
  const pt = new THREE.IcosahedronGeometry(0.45, 0).toNonIndexed(); pt.scale(1, 0.75, 1); pt.translate(0, 0.72, 0);
  const planter = coloredGeometry([[pb, [0.6, 0.58, 0.54]], [pt, leaf]]);
  return [shrub, flower, hedge, planter];
}

