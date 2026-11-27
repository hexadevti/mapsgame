// Física arcade do carro, em coordenadas locais do mundo (x leste, y norte, z altitude).
const DEG = Math.PI / 180;

export const CAR = {
  maxSpeed: 50,       // m/s (180 km/h)
  accel: 4.5,         // m/s² na arrancada
  brake: 9,           // m/s²
  reverseMax: 8,      // m/s
  wheelBase: 2.7,
  maxSteer: 0.6,      // rad em baixa velocidade
  eyeHeight: 1.2,
};

export class Car {
  constructor() { this.reset(0, 0, 0, 0); }

  reset(x, y, z, heading) {
    this.x = x; this.y = y; this.z = z;
    this.viewZ = z;          // altura suavizada para câmera/modelo (sem trepidar)
    this.heading = heading;  // graus, 0 = norte, horário
    this.speed = 0;          // m/s (negativo = ré)
    this.steer = 0;
    this.vz = 0;
    this.pitch = 0;          // graus (inclinação da via)
    this.road = null;        // via OSM sob o carro
    this.blocked = 99;       // tempo desde a última batida (para o HUD)
  }

  update(dt, input, world) {
    const v = this.speed;
    // ---- longitudinal
    let a = 0;
    if (input.throttle) {
      a += v < -0.3 ? CAR.brake : CAR.accel * Math.max(0, 1 - v / CAR.maxSpeed);
    }
    if (input.brake) {
      a -= v > 0.3 ? CAR.brake : (v > -CAR.reverseMax ? CAR.accel * 0.7 : 0);
    }
    if (input.handbrake) a -= Math.sign(v) * 12;
    // arrasto e rolamento
    a -= Math.sign(v) * (0.35 + 0.0009 * v * v);
    // gravidade na rampa
    a -= 9.8 * Math.sin(this.pitch * DEG);
    let nv = v + a * dt;
    if (!input.throttle && !input.brake && Math.abs(nv) < 0.25) nv = 0;
    // arrasto/freio de mão não invertem o sentido
    if (v > 0 && nv < 0 && !input.brake) nv = 0;
    if (v < 0 && nv > 0 && !input.throttle) nv = 0;
    this.speed = Math.max(-CAR.reverseMax, Math.min(CAR.maxSpeed, nv));

    // ---- direção (menos esterço em alta velocidade)
    const maxSteer = CAR.maxSteer / (1 + Math.abs(this.speed) / 9);
    const target = input.steer * maxSteer;
    this.steer += (target - this.steer) * Math.min(1, dt * 6);
    const yawRate = (this.speed / CAR.wheelBase) * Math.tan(this.steer); // rad/s
    this.heading = (this.heading + (yawRate / DEG) * dt + 360) % 360;

    // ---- movimento sobre a superfície
    const h = this.heading * DEG;
    const step = this.speed * dt;
    const nx = this.x + Math.sin(h) * step;
    const ny = this.y + Math.cos(h) * step;
    const hit = world.surface.query(nx, ny, this.z);
    let groundZ;
    if (world.obstacles?.hit(nx, ny, 0.9) || (hit?.way?.kind !== 'drive' && world.buildings?.hit(nx, ny, 0.9, this.z))) {
      groundZ = null; // árvore, poste, carro estacionado ou parede de prédio
    } else if (hit) {
      groundZ = hit.z;
    } else if (this.road && this.road.struct) {
      groundZ = null; // não sai pela lateral de viaduto/túnel
    } else {
      const t = world.terrainAt(nx, ny);
      groundZ = t == null || t > this.z + 1.2 ? null : t;
    }
    this.blocked += dt;
    if (groundZ == null) {
      // bateu: volta um pouco
      this.speed = -this.speed * 0.25;
      this.blocked = 0;
      return;
    }
    this.x = nx; this.y = ny;
    if (groundZ >= this.z - 0.6) {
      this.z = groundZ;
      this.vz = 0;
    } else {
      // caindo
      this.vz -= 9.8 * dt;
      this.z = Math.max(groundZ, this.z + this.vz * dt);
    }
    this.road = hit ? hit.way : null;

    // inclinação pela altura das rodas da frente e de trás (não pela variação
    // entre quadros, que é ruidosa e fazia a câmera "pular")
    const half = CAR.wheelBase / 2;
    const fx = Math.sin(h) * half, fy = Math.cos(h) * half;
    const zf = world.surface.query(this.x + fx, this.y + fy, this.z)?.z ?? this.z;
    const zr = world.surface.query(this.x - fx, this.y - fy, this.z)?.z ?? this.z;
    const slope = Math.max(-20, Math.min(20, Math.atan2(zf - zr, CAR.wheelBase) / DEG));
    this.pitch += (slope - this.pitch) * Math.min(1, dt * 6);

    // suspensão: a vista acompanha a altura com um pequeno atraso
    if (Math.abs(this.z - this.viewZ) > 3) this.viewZ = this.z;
    else this.viewZ += (this.z - this.viewZ) * Math.min(1, dt * 10);
  }
}
