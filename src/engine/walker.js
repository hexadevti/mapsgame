// Pedestre: boneco low-poly + física simples (andar, correr, pular, colidir com paredes e seguir o chão).
// Controles no estilo Roblox: WASD relativo à câmera, Espaço pula; o boneco vira para onde anda.

import * as THREE from 'three';

const RADIUS = 0.35;      // raio de colisão (m)
const WALK = 4.5;         // m/s (≈ 16 studs/s)
const RUN = 9;
const JUMP_V = 8;         // m/s → ~1,3 m de pulo
const GRAVITY = 25;
const FOOT_LIFT = 0.2;    // as ruas 3D ficam um pouco acima do chão
const STEP_UP = 0.6;      // degrau máximo que se sobe andando

export class Walker {
  constructor(scene, world) {
    this.world = world;
    this.pos = new THREE.Vector3();   // pés
    this.vy = 0;
    this.onGround = true;
    this.facing = 0;                  // graus, mesmo sentido do heading da câmera
    this.phase = 0;
    this.speed = 0;
    this.model = makeModel();
    this.model.visible = false;
    scene.add(this.model);
    // sombra "bolha" no chão (a sombra do sol só é refeita quando a vista muda)
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const x = c.getContext('2d'), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(0,0,0,0.45)'); gr.addColorStop(0.6, 'rgba(0,0,0,0.25)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
    this.blob = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    }));
    this.blob.renderOrder = 2;
    this.blob.visible = false;
    scene.add(this.blob);
  }

  place(x, z, facing) {
    const g = this.ground(x, z);
    this.pos.set(x, g, z);
    this.vy = 0; this.onGround = true; this.facing = facing; this.speed = 0;
    this.pushOut(); this.pushOut();
    this.sync(0);
  }
  ground(x, z) { return (this.world.heightAt(x, z) ?? this.pos.y - FOOT_LIFT) + FOOT_LIFT; }

  /** input: {fwd, side, run, jump}; camHeading em graus. */
  update(dt, input, camHeading) {
    const h = camHeading * Math.PI / 180;
    // frente da câmera no chão = (sin h, -cos h); direita = (cos h, sin h)
    let mx = Math.sin(h) * input.fwd + Math.cos(h) * input.side;
    let mz = -Math.cos(h) * input.fwd + Math.sin(h) * input.side;
    const len = Math.hypot(mx, mz);
    const target = len > 0 ? (input.run ? RUN : WALK) : 0;
    this.speed += (target - this.speed) * (1 - Math.exp(-dt * 12));
    if (len > 0) {
      mx /= len; mz /= len;
      const want = Math.atan2(mx, -mz) * 180 / Math.PI;
      let d = ((want - this.facing + 540) % 360) - 180;
      this.facing += d * (1 - Math.exp(-dt * 14));
    }
    // movimento horizontal em passos curtos, resolvendo colisão em cada um
    const dist = this.speed * dt, steps = Math.max(1, Math.ceil(dist / 0.25));
    const fr = this.facing * Math.PI / 180, dx = Math.sin(fr), dz = -Math.cos(fr);
    const ux = len > 0 ? mx : dx, uz = len > 0 ? mz : dz;
    for (let s = 0; s < steps; s++) {
      const ox = this.pos.x, oz = this.pos.z;
      this.pos.x += ux * dist / steps; this.pos.z += uz * dist / steps;
      // não sobe paredões de relevo (barranco) andando
      const g = this.ground(this.pos.x, this.pos.z);
      if (this.onGround && g - this.pos.y > STEP_UP) { this.pos.x = ox; this.pos.z = oz; break; }
      this.pushOut(); this.pushOut();
    }
    // vertical
    if (input.jump && this.onGround) { this.vy = JUMP_V; this.onGround = false; }
    this.vy -= GRAVITY * dt;
    this.pos.y += this.vy * dt;
    const g = this.ground(this.pos.x, this.pos.z);
    if (this.pos.y <= g || (this.onGround && this.vy <= 0 && this.pos.y - g < 0.5)) {
      this.pos.y = g; this.vy = 0; this.onGround = true;
    } else this.onGround = false;
    this.sync(dt);
  }

  /** empurra o círculo do pedestre para fora das paredes que cruzam a altura do corpo */
  pushOut() {
    const n = this.world.wallsNear(this.pos.x, this.pos.z, RADIUS + 0.5), a = this.world.wallBuf;
    const y0 = this.pos.y + 0.3, y1 = this.pos.y + 1.7;
    for (let k = 0; k < n; k++) {
      const o = k * 6;
      if (a[o + 5] < y0 || a[o + 4] > y1) continue; // parede abaixo (degrau) ou acima (marquise)
      const x0 = a[o], z0 = a[o + 1], ex = a[o + 2] - x0, ez = a[o + 3] - z0;
      const l2 = ex * ex + ez * ez;
      let t = l2 > 0 ? ((this.pos.x - x0) * ex + (this.pos.z - z0) * ez) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const cx = x0 + ex * t, cz = z0 + ez * t;
      let px = this.pos.x - cx, pz = this.pos.z - cz;
      const d = Math.hypot(px, pz);
      if (d >= RADIUS) continue;
      if (d < 1e-4) { // em cima da linha: sai pelo lado de fora do anel (direita do sentido)
        const el = Math.sqrt(l2) || 1; px = ez / el; pz = -ex / el;
      } else { px /= d; pz /= d; }
      const push = RADIUS - Math.max(d, 0);
      this.pos.x += px * push; this.pos.z += pz * push;
    }
  }

  /**
   * Primeiro ponto do segmento a→b (mundo) bloqueado por parede; devolve a fração [0,1].
   * Usado para a câmera não atravessar prédios.
   */
  segmentBlock(a, b) {
    const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, r = Math.hypot(b.x - a.x, b.z - a.z) / 2 + 0.5;
    const n = this.world.wallsNear(mx, mz, r), w = this.world.wallBuf;
    let best = 1;
    const dx = b.x - a.x, dz = b.z - a.z;
    for (let k = 0; k < n; k++) {
      const o = k * 6, x0 = w[o], z0 = w[o + 1], ex = w[o + 2] - x0, ez = w[o + 3] - z0;
      const den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((x0 - a.x) * ez - (z0 - a.z) * ex) / den;
      const u = ((x0 - a.x) * dz - (z0 - a.z) * dx) / den;
      if (t < 0 || t > best || u < 0 || u > 1) continue;
      const y = a.y + (b.y - a.y) * t;
      if (y < w[o + 4] || y > w[o + 5]) continue;
      best = t;
    }
    return best;
  }

  setVisible(v) { this.model.visible = v; this.blob.visible = v; }

  sync(dt) {
    const m = this.model;
    const g = this.ground(this.pos.x, this.pos.z);
    this.blob.position.set(this.pos.x, g + 0.03, this.pos.z);
    this.blob.scale.setScalar(Math.max(0.4, 1 - (this.pos.y - g) * 0.25));
    m.position.copy(this.pos);
    m.rotation.y = -this.facing * Math.PI / 180;
    // balanço de braços e pernas proporcional à velocidade
    const sp = Math.min(1, this.speed / WALK);
    this.phase += dt * (4 + this.speed * 1.6);
    const sw = Math.sin(this.phase) * 0.7 * sp * (this.onGround ? 1 : 0.3);
    const P = m.userData.parts;
    P.legL.rotation.x = sw; P.legR.rotation.x = -sw;
    P.armL.rotation.x = -sw * 0.8; P.armR.rotation.x = sw * 0.8;
    P.body.position.y = Math.abs(Math.cos(this.phase)) * 0.04 * sp;
  }
}

// boneco low-poly (~1,75 m), faces chapadas, cores lisas
function makeModel() {
  const mat = (c) => new THREE.MeshLambertMaterial({ color: c, flatShading: true });
  const skin = mat('#d9a27a'), shirt = mat('#3f7fbf'), pants = mat('#3b3f4a'), shoe = mat('#2a2a2a'), hair = mat('#3a2a1e');
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const mesh = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); return o; };
  // perna: pivô no quadril
  const leg = (x) => {
    const g = new THREE.Group(); g.position.set(x, 0.92, 0);
    g.add(mesh(new THREE.CylinderGeometry(0.085, 0.07, 0.82, 6), pants, 0, -0.41, 0));
    g.add(mesh(new THREE.BoxGeometry(0.13, 0.08, 0.26), shoe, 0, -0.86, -0.05));
    body.add(g); return g;
  };
  const arm = (x) => {
    const g = new THREE.Group(); g.position.set(x, 1.42, 0);
    g.add(mesh(new THREE.CylinderGeometry(0.06, 0.05, 0.62, 6), shirt, 0, -0.3, 0));
    g.add(mesh(new THREE.IcosahedronGeometry(0.06, 0), skin, 0, -0.64, 0));
    body.add(g); return g;
  };
  const legL = leg(-0.1), legR = leg(0.1);
  body.add(mesh(new THREE.CylinderGeometry(0.2, 0.16, 0.6, 7), shirt, 0, 1.2, 0));
  const armL = arm(-0.26), armR = arm(0.26);
  body.add(mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.08, 6), skin, 0, 1.53, 0));
  body.add(mesh(new THREE.IcosahedronGeometry(0.13, 1), skin, 0, 1.66, 0));
  body.add(mesh(new THREE.IcosahedronGeometry(0.135, 1).scale(1, 0.6, 1), hair, 0, 1.73, 0.015));
  root.userData.parts = { body, legL, legR, armL, armR };
  return root;
}
