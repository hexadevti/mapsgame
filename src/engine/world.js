// Mundo em blocos: escolhe quais tiles mostrar (quadtree por distância à câmera), pede aos workers,
// cria as malhas e descarta o que ficou longe. Nada de malha gigante: cada bloco é independente,
// o three descarta (frustum) os que estão fora da vista e o nível de detalhe cai com a distância.
//
// Coordenadas do mundo: metros a partir da origem escolhida; x = leste, y = altura, z = sul.

import * as THREE from 'three';

const C = 40075016.686;
const DEG = Math.PI / 180;
const MIN_Z = 12, MAX_Z = 16;
const SPLIT = 1.25;          // divide o tile quando a câmera está a menos de SPLIT × (tamanho) dele
const HOT_K = 3;             // um ponto de interesse (world.hot) pesa como a câmera HOT_K× mais longe: detalhe máximo até ~450 m dele
const MAX_CACHED = 80;      // blocos guardados (visíveis ou não) antes de descartar os mais antigos
const BUILD_BUDGET_MS = 6;   // tempo por quadro para transformar blocos recebidos em malhas

const key = (z, x, y) => `${z}/${x}/${y}`;

export class World {
  constructor(scene, renderer) {
    this.root = new THREE.Group();
    scene.add(this.root);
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
    this.workers = Array.from({ length: n }, () => {
      const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      w.onmessage = (e) => this.onMessage(e.data);
      w.onerror = (e) => console.error('[worker]', e.message);
      w.busy = 0;
      return w;
    });

    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.aniso = aniso;
    this.matRoad = new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.matBld = new THREE.MeshLambertMaterial({ vertexColors: true });
    // sombra pelas faces de trás (objetos fechados): a sombra nasce colada na base, sem margem de bias
    this.matBld.shadowSide = THREE.BackSide;
    // camada "Reflexos" (layers/atmosphere.js): janelas nas paredes dos prédios; água pintada no chão e nas áreas vetoriais
    this.matBld.defines = { A_WINDOWS: 1 };
    this.matRoad.defines = { A_WATER: 1, A_GRASS: 1 };
    // água com superfície plana no nível da margem (engine/water.js); reflexos pela camada "Reflexos na água"
    this.matWater = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.matWater.defines = { A_WATER: 1, A_WATER_FLAT: 1 };
    // pontes, pilares, muros e emboques (camada "Ruas realistas"): projetam sombra
    this.matStruct = new THREE.MeshLambertMaterial({ vertexColors: true });
    // camada "Mapa das vias" (depuração): eixos do dado de origem, sempre por cima do 3D
    this.matDbg = new THREE.MeshBasicMaterial({ vertexColors: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide, transparent: true, opacity: 0.9 });
    this.opts = { realRoads: false, riverBeds: false, estHeights: false, overture: false, satVeg: false, satGround: false, airports: false, roadMap: false, roadSkip: '', life: false, lifeZ: 16, parking: false, lighting: false,
      disk: typeof location === 'undefined' || !new URLSearchParams(location.search).has('nodisk') }; // blocos montados em disco (?nodisk desliga)
    // manta das copas (vegetação pela foto de satélite): facetada, cor por vértice
    this.matCanopy = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.matCanopy.defines = { A_CANOPY: 1 };
    this.matTrunk = new THREE.MeshLambertMaterial({ color: new THREE.Color().setRGB(0.17, 0.11, 0.07) });
    this.trunkGeo = new THREE.CylinderGeometry(0.16, 0.24, 1, 6, 1, true).translate(0, 0.5, 0);
    this.matTree = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.matTree.shadowSide = THREE.BackSide;
    this.treeGeo = makeTreeGeometry();
    this.shrubGeo = makeShrubGeometry();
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
    for (const c of this.chunks.values()) if (k === 'riverBeds' || k === 'estHeights' || k === 'overture' || k === 'satVeg' || k === 'satGround' || k === 'airports' || k === 'roadSkip' || c.z === MAX_Z || (k === 'life' && c.z >= this.opts.lifeZ)) c.stale = true; // leito dos rios muda o relevo, e a altura estimada os prédios, de todos os níveis
  }
  /** opções que valem para o bloco z (a rede do trânsito só até o zoom mínimo dela): o que vai para o worker e para a chave do disco */
  optsFor(z) {
    const { lifeZ, ...o } = this.opts;
    if (o.life && z < lifeZ) o.life = false;
    if (z < MAX_Z) o.parking = o.lighting = false; // carros estacionados e postes só no bloco detalhado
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
    this.byId.delete(msg.id);
    c.worker.busy--;
    c.loading = false;
    if (msg.disk) this.stats.disk++;
    if (!msg.ok) {
      console.warn('[bloco]', c.key, msg.error);
      if (c.state === 'ready') return; // refazendo: fica o que já estava
      c.state = 'failed'; c.retryAt = performance.now() + 4000; this.stats.failed++;
      return;
    }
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
  update(cam, groundY, heading = null) {
    if (this.K == null) return;
    const now = performance.now();
    const cx = cam.x, cz = cam.z, hy = Math.max(0, cam.y - groundY);
    // ordem de carga: do ponto de vista para fora. Prioridade = distância, com peso maior para o que fica
    // atrás da câmera (até 1,8× bem atrás), para a frente da vista encher primeiro.
    const fx = heading == null ? 0 : Math.sin(heading * Math.PI / 180), fz = heading == null ? 0 : -Math.cos(heading * Math.PI / 180);
    const prio = (b, dist) => {
      const ox = b.x0 + b.S / 2 - cx, oz = b.z0 + b.S / 2 - cz, l = Math.hypot(ox, oz);
      if (l < b.S * 0.75) return dist; // bloco em volta da câmera
      return dist * (1 + 0.4 * (1 - (ox * fx + oz * fz) / l));
    };
    this.camXZ = [cx, cz, prio];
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
      // pontos de interesse fora da câmera (o caminho do veículo acompanhado): detalham um corredor estreito em volta
      for (const h of self.hot) { const d = HOT_K * Math.hypot(Math.max(b.x0 - h.x, 0, h.x - (b.x0 + b.S)), Math.max(b.z0 - h.z, 0, h.z - (b.z0 + b.S))); if (d < dist) dist = d; }
      const c = self.chunks.get(k);
      if (z < MAX_Z && dist < SPLIT * b.S) {
        const parts = [visit(z + 1, 2 * x, 2 * y), visit(z + 1, 2 * x + 1, 2 * y), visit(z + 1, 2 * x, 2 * y + 1), visit(z + 1, 2 * x + 1, 2 * y + 1)];
        if (parts.every((p) => p.complete)) return { list: parts.flatMap((p) => p.list), complete: true };
        if (c?.state === 'ready') return { list: [c], complete: true };
        return { list: parts.flatMap((p) => p.list), complete: false };
      }
      wantLeaves.push({ z, x, y, k, dist, pri: prio(b, dist) });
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
    for (const k of touched) { const c = this.chunks.get(k); if (c) c.used = now; }

    // pedidos: os que faltam, mais perto primeiro (fora da vista conta como mais longe)
    const missing = wantLeaves.filter((l) => {
      const c = this.chunks.get(l.k);
      return !c || (c.state === 'failed' && now > c.retryAt) || (c.stale && c.state === 'ready' && !c.loading);
    });
    missing.sort((a, b) => a.pri - b.pri);
    this.missing = missing.length;
    this.nearMissing = wantLeaves.filter((l) => l.z >= 15 && this.chunks.get(l.k)?.state !== 'ready').length;
    // só a frente da fila: um bloco longe não pula na frente de um perto. Se o worker preferido (o que já tem
    // o tile vetorial decodificado) estiver ocupado, o bloco perto vai para outro worker livre.
    const ahead = this.workers.length * 2;
    for (let i = 0; i < missing.length && i < ahead; i++) {
      const l = missing[i];
      let w = this.workerFor(l.z, l.x, l.y);
      if (w.busy >= 2) w = this.workerFor(l.z, l.x, l.y, 1); // um único reserva: o modelo de ruas não se espalha por todos
      if (w.busy >= 2) continue;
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
    c.loading = true; c.stale = false; c.worker = w; c.gen = this.generation;
    (this.byId ??= new Map()).set(id, c);
    w.busy++;
    this.stats.requested++;
    w.postMessage({ type: 'chunk', id, z: l.z, x: l.x, y: l.y, S: b.S, opts: this.optsFor(l.z) });
  }

  // transforma respostas em malhas, com limite de tempo por quadro
  pump() {
    const t0 = performance.now();
    if (this.arrived.length > 1 && this.camXZ) { // monta primeiro o que está mais perto da vista
      const [cx, cz, prio] = this.camXZ;
      const p = (c) => { const b = c.box; return prio(b, Math.hypot(Math.max(b.x0 - cx, 0, cx - b.x0 - b.S), Math.max(b.z0 - cz, 0, cz - b.z0 - b.S))); };
      this.arrived.sort((a, b) => p(a.c) - p(b.c));
    }
    while (this.arrived.length && performance.now() - t0 < BUILD_BUDGET_MS) {
      const { c, msg } = this.arrived.shift();
      if (c.gen !== this.generation || this.chunks.get(c.key) !== c) { msg.tex?.close?.(); continue; }
      this.buildMeshes(c, msg);
    }
  }

  buildMeshes(c, msg) {
    const g = c.group;
    if (g.children.length) { // bloco refeito: troca as malhas antigas
      for (const o of [...g.children]) { this.disposeObj(o); g.remove(o); }
      c.bld = c.ground = null;
    }
    const geo = (o) => {
      const bg = new THREE.BufferGeometry();
      bg.setAttribute('position', new THREE.BufferAttribute(o.pos, 3));
      bg.setAttribute('normal', new THREE.BufferAttribute(o.nrm, 3));
      if (o.col) bg.setAttribute('color', new THREE.BufferAttribute(o.col, 3));
      if (o.uv) bg.setAttribute('uv', new THREE.BufferAttribute(o.uv, 2));
      if (o.win) bg.setAttribute('aWin', new THREE.BufferAttribute(o.win, 4));
      bg.setIndex(new THREE.BufferAttribute(o.idx, 1));
      return bg;
    };
    const tex = new THREE.Texture(msg.tex);
    tex.flipY = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.aniso;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    const groundMat = new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide, alphaTest: msg.holes ? 0.5 : 0 });
    groundMat.defines = { A_WATER: 1, A_GRASS: 1 };
    const ground = new THREE.Mesh(geo(msg.ground), groundMat);
    ground.receiveShadow = true;
    ground.userData.ground = true;
    g.add(ground);
    c.N = msg.N; c.S = msg.S; c.heights = msg.ground.pos;
    c.net = msg.net || null; // camada "Vida" (life/life.js)
    c.parked = msg.parked || null; // camada "Carros estacionados" (life/parked.js)
    c.lights = msg.lights || null; c.wires = msg.wires || null; // camada "Iluminação pública" (layers/lighting.js)
    c.ground = ground;
    if (msg.roads) {
      const r = new THREE.Mesh(geo(msg.roads), this.matRoad);
      r.receiveShadow = true;
      g.add(r);
    }
    if (msg.struct) {
      const s = new THREE.Mesh(geo(msg.struct), this.matStruct);
      s.castShadow = true; s.receiveShadow = true;
      g.add(s);
    }
    if (msg.dbg) {
      const dg = new THREE.Mesh(geo(msg.dbg), this.matDbg);
      dg.renderOrder = 999;
      g.add(dg);
    }
    if (msg.water) {
      const w = new THREE.Mesh(geo(msg.water), this.matWater);
      w.receiveShadow = true;
      g.add(w);
    }
    if (msg.bld) {
      const b = new THREE.Mesh(geo(msg.bld), this.matBld);
      b.castShadow = true; b.receiveShadow = true;
      b.userData.solid = true;
      g.add(b);
      c.bld = b;
    }
    if (msg.canopy) {
      const cg = geo(msg.canopy);
      cg.setAttribute('aCanH', new THREE.BufferAttribute(msg.canopy.ah, 1));
      const cp = new THREE.Mesh(cg, this.matCanopy);
      cp.castShadow = true; cp.receiveShadow = true;
      g.add(cp);
    }
    if (msg.trunks) {
      const t = msg.trunks, n = t.length / 5, mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
      const im = new THREE.InstancedMesh(this.trunkGeo, this.matTrunk, n);
      for (let i = 0; i < n; i++) { const k = i * 5; im.setMatrixAt(i, mtx.compose(p.set(t[k], t[k + 1], t[k + 2]), q, s.set(t[k + 4], t[k + 3], t[k + 4]))); }
      im.computeBoundingSphere();
      im.castShadow = true; im.receiveShadow = true;
      g.add(im);
    }
    if (msg.trees) {
      const t = msg.trees, n = t.length / 5;
      const im = new THREE.InstancedMesh(this.treeGeo, this.matTree, n);
      const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
      const up = new THREE.Vector3(0, 1, 0);
      for (let i = 0; i < n; i++) {
        const k = i * 5, sc = t[k + 3], v = t[k + 4];
        q.setFromAxisAngle(up, v * Math.PI * 2);
        s.set(sc, sc * (0.9 + v * 0.25), sc);
        p.set(t[k], t[k + 1], t[k + 2]);
        im.setMatrixAt(i, mtx.compose(p, q, s));
        im.setColorAt(i, col.setRGB(0.85 + v * 0.25, 0.9 + (1 - v) * 0.15, 0.8 + v * 0.1));
      }
      im.computeBoundingSphere();
      im.castShadow = true; im.receiveShadow = true;
      g.add(im);
      if (c.z >= 15) {
        const ao = new THREE.InstancedMesh(this.aoGeo, this.matAO, n);
        for (let i = 0; i < n; i++) {
          const k = i * 5, sc = t[k + 3] * 6.5;
          p.set(t[k], t[k + 1] + 0.06, t[k + 2]); s.set(sc, 1, sc); q.identity();
          ao.setMatrixAt(i, mtx.compose(p, q, s));
        }
        ao.computeBoundingSphere();
        ao.renderOrder = 1;
        g.add(ao);
      }
    }
    if (msg.shrubs) {   // plantas baixas do chão livre (camada "Gramados pela foto")
      const t = msg.shrubs, n = t.length / 5;
      const im = new THREE.InstancedMesh(this.shrubGeo, this.matTree, n);
      const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
      const up = new THREE.Vector3(0, 1, 0);
      for (let i = 0; i < n; i++) {
        const k = i * 5, sc = t[k + 3], v = t[k + 4];
        q.setFromAxisAngle(up, v * Math.PI * 2);
        p.set(t[k], t[k + 1], t[k + 2]); s.set(sc * (0.9 + 0.3 * v), sc * (0.7 + 0.5 * v), sc);
        im.setMatrixAt(i, mtx.compose(p, q, s));
        im.setColorAt(i, col.setRGB(0.85 + v * 0.3, 0.92 + (1 - v) * 0.15, 0.8 + v * 0.15));
      }
      im.computeBoundingSphere();
      im.castShadow = true; im.receiveShadow = true;
      g.add(im);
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
    if (o.geometry && o.geometry !== this.treeGeo && o.geometry !== this.shrubGeo && o.geometry !== this.aoGeo && o.geometry !== this.trunkGeo) o.geometry.dispose();
    if (o.material && o.material !== this.matRoad && o.material !== this.matBld && o.material !== this.matTree && o.material !== this.matAO && o.material !== this.matStruct && o.material !== this.matDbg && o.material !== this.matWater && o.material !== this.matCanopy && o.material !== this.matTrunk) {
      o.material.map?.dispose(); o.material.dispose();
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
    const mx = x / this.K + this.mx0, my = z / this.K + this.my0;
    for (let zz = MAX_Z; zz >= MIN_Z; zz--) {
      const n = 2 ** zz, tx = Math.floor(mx * n), ty = Math.floor(my * n);
      const c = this.chunks.get(key(zz, tx, ty));
      if (!c || c.state !== 'ready') continue;
      const N = c.N, d = c.S / N, W = N + 1, P = c.heights;
      let u = (x - c.box.x0) / d, v = (z - c.box.z0) / d;
      u = Math.min(N, Math.max(0, u)); v = Math.min(N, Math.max(0, v));
      const i = Math.min(N - 1, Math.floor(u)), j = Math.min(N - 1, Math.floor(v)), fx = u - i, fy = v - j;
      const h = (ii, jj) => P[(jj * W + ii) * 3 + 1];
      const h00 = h(i, j), h10 = h(i + 1, j), h01 = h(i, j + 1), h11 = h(i + 1, j + 1);
      return fx + fy <= 1 ? h00 + fx * (h10 - h00) + fy * (h01 - h00) : h11 + (1 - fx) * (h01 - h11) + (1 - fy) * (h10 - h11);
    }
    return null;
  }

  /** Objetos atingíveis por raio (chão e prédios dos blocos visíveis). */
  pickables() {
    const out = [];
    for (const c of this.visible) { if (c.ground) out.push(c.ground); if (c.bld) out.push(c.bld); }
    return out;
  }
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

// árvore low-poly: tronco de 5 lados + copa icosaedro (faces chapadas), cores no vértice
/** Arbusto: bola facetada achatada, ~1,6 m de largura e ~1 m de altura na escala 1, apoiada no chão. */
function makeShrubGeometry() {
  const a = new THREE.IcosahedronGeometry(0.8, 0).toNonIndexed();
  a.scale(1, 0.62, 1); a.translate(0, 0.42, 0);
  const b = new THREE.IcosahedronGeometry(0.5, 0).toNonIndexed();
  b.translate(0.45, 0.35, 0.2);
  return coloredGeometry([[a, [0.24, 0.4, 0.15]], [b, [0.28, 0.44, 0.17]]]);
}

function makeTreeGeometry() {
  const trunk = new THREE.CylinderGeometry(0.22, 0.32, 2.6, 5, 1).toNonIndexed();
  trunk.translate(0, 1.3, 0);
  const crown = new THREE.IcosahedronGeometry(2.4, 0);
  crown.scale(1, 1.2, 1);
  crown.translate(0, 4.6, 0);
  return coloredGeometry([[trunk, [0.32, 0.22, 0.14]], [crown, [0.2, 0.36, 0.13]]]);
}

/** Junta partes (geometria, cor) numa só geometria com cor por vértice. */
function coloredGeometry(parts) {
  let total = 0;
  for (const [g] of parts) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3), nrm = new Float32Array(total * 3), col = new Float32Array(total * 3);
  let o = 0;
  for (const [g, c] of parts) {
    g.computeVertexNormals();
    pos.set(g.attributes.position.array, o * 3);
    nrm.set(g.attributes.normal.array, o * 3);
    for (let i = 0; i < g.attributes.position.count; i++) col.set(c, (o + i) * 3);
    o += g.attributes.position.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
