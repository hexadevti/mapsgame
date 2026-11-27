// Modelo de voo "arcade": simples, divertido e fácil de evoluir.
const DEG = Math.PI / 180;
const G = 9.81;
const M_PER_DEG_LAT = 111320;

export const CONFIG = {
  maxSpeed: 250,       // m/s (~900 km/h) com motor a 100%
  stallSpeed: 38,      // m/s abaixo disso o avião perde sustentação
  rollRate: 110,       // graus/s
  pitchRate: 45,       // graus/s
  yawRate: 20,         // graus/s
  maxPitch: 85,
  maxRoll: 85,
  autoLevel: 0.9,      // quanto o avião volta sozinho a ficar nivelado (arcade)
  throttleRate: 0.45,  // variação do motor por segundo
  ceiling: 12000,      // altitude máxima (m)
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class Aircraft {
  constructor() {
    this.reset(0, 0, 500, 0);
  }

  reset(lng, lat, alt, heading) {
    this.lng = lng;
    this.lat = lat;
    this.alt = alt;            // metros acima do nível do mar
    this.heading = heading;    // graus, 0 = norte, horário
    this.pitch = 0;            // graus, positivo = nariz para cima
    this.roll = 0;             // graus, positivo = asa direita para baixo
    this.speed = 90;           // m/s
    this.throttle = 0.45;      // 0..1
    this.verticalSpeed = 0;
    this.stalled = false;
  }

  /**
   * @param {number} dt segundos
   * @param {{throttle:number, pitch:number, roll:number, yaw:number}} input valores -1..1
   */
  update(dt, input) {
    const c = CONFIG;

    // Motor
    this.throttle = clamp(this.throttle + input.throttle * c.throttleRate * dt, 0, 1);

    // Autoridade dos comandos cresce com a velocidade
    const authority = clamp(this.speed / 80, 0.15, 1);

    // Rolagem
    if (input.roll !== 0) {
      this.roll += input.roll * c.rollRate * authority * dt;
    } else {
      this.roll -= this.roll * c.autoLevel * dt;
    }
    this.roll = clamp(this.roll, -c.maxRoll, c.maxRoll);

    // Arfagem no referencial do avião: puxar com asa inclinada também curva
    const pitchDelta = input.pitch * c.pitchRate * authority * dt;
    const rollRad = this.roll * DEG;
    this.pitch += pitchDelta * Math.cos(rollRad);
    this.heading += pitchDelta * Math.sin(rollRad);

    // Curva coordenada: inclinação gera mudança de rumo
    const turnRate = (G * Math.tan(rollRad)) / Math.max(this.speed, 30); // rad/s
    this.heading += (turnRate / DEG) * dt;

    // Leme
    this.heading += input.yaw * c.yawRate * authority * dt;
    this.heading = ((this.heading % 360) + 360) % 360;

    // Velocidade: motor + gravidade (subir perde velocidade, descer ganha)
    const pitchRad = this.pitch * DEG;
    const target = this.throttle * c.maxSpeed;
    this.speed += (target - this.speed) * 0.35 * dt;
    this.speed -= G * Math.sin(pitchRad) * dt;
    this.speed = clamp(this.speed, 0, c.maxSpeed * 1.3);

    // Estol: nariz cai e o avião afunda
    let sink = 0;
    this.stalled = this.speed < c.stallSpeed;
    if (this.stalled) {
      const k = (c.stallSpeed - this.speed) / c.stallSpeed;
      this.pitch -= 40 * k * dt;
      sink = 25 * k;
    }
    this.pitch = clamp(this.pitch, -c.maxPitch, c.maxPitch);

    // Movimento
    const p = this.pitch * DEG;
    const h = this.heading * DEG;
    const horizontal = this.speed * Math.cos(p) * dt;
    this.verticalSpeed = this.speed * Math.sin(p) - sink;
    this.alt = Math.min(this.alt + this.verticalSpeed * dt, c.ceiling);
    this.lat += (horizontal * Math.cos(h)) / M_PER_DEG_LAT;
    this.lng += (horizontal * Math.sin(h)) / (M_PER_DEG_LAT * Math.cos(this.lat * DEG));
  }
}
