const $ = (id) => document.getElementById(id);
const el = {
  hud: $('hud'),
  speed: $('hud-speed'),
  throttle: $('hud-throttle'),
  alt: $('hud-alt'),
  agl: $('hud-agl'),
  vs: $('hud-vs'),
  heading: $('hud-heading'),
  city: $('hud-city'),
  warning: $('hud-warning'),
  attitude: $('attitude'),
};
const ctx = el.attitude.getContext('2d');

export function showHud(show) {
  el.hud.classList.toggle('hidden', !show);
}

export function setCityLabel(text) {
  el.city.textContent = text;
}

export function updateHud(plane, groundElevation) {
  el.speed.textContent = Math.round(plane.speed * 3.6);
  el.throttle.style.width = `${Math.round(plane.throttle * 100)}%`;
  el.alt.textContent = Math.round(plane.alt);
  const agl = groundElevation == null ? null : plane.alt - groundElevation;
  el.agl.textContent = agl == null ? '--' : Math.round(agl);
  el.vs.textContent = plane.verticalSpeed.toFixed(1);
  el.heading.textContent = `${String(Math.round(plane.heading) % 360).padStart(3, '0')}°`;

  let warning = '';
  if (plane.stalled) warning = 'ESTOL';
  else if (agl != null && agl < 120 && plane.verticalSpeed < -3) warning = 'TERRENO — ARREMETA';
  el.warning.textContent = warning;

  drawAttitude(plane.pitch, plane.roll);
}

// Horizonte artificial
function drawAttitude(pitch, roll) {
  const w = el.attitude.width, h = el.attitude.height, r = w / 2;
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  ctx.beginPath();
  ctx.arc(r, r, r - 1, 0, Math.PI * 2);
  ctx.clip();

  ctx.translate(r, r);
  ctx.rotate((-roll * Math.PI) / 180);
  const pxPerDeg = 2;
  ctx.translate(0, pitch * pxPerDeg);

  ctx.fillStyle = 'rgba(60,130,220,0.75)';
  ctx.fillRect(-w, -h * 2, w * 2, h * 2);
  ctx.fillStyle = 'rgba(140,90,40,0.75)';
  ctx.fillRect(-w, 0, w * 2, h * 2);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-w, 0); ctx.lineTo(w, 0); ctx.stroke();

  ctx.lineWidth = 1;
  ctx.font = '9px monospace';
  ctx.fillStyle = '#fff';
  for (let d = -60; d <= 60; d += 10) {
    if (d === 0) continue;
    const y = -d * pxPerDeg;
    const len = d % 20 === 0 ? 24 : 12;
    ctx.beginPath(); ctx.moveTo(-len, y); ctx.lineTo(len, y); ctx.stroke();
    if (d % 20 === 0) ctx.fillText(String(Math.abs(d)), len + 3, y + 3);
  }
  ctx.restore();

  // Símbolo fixo do avião
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(r - 40, r); ctx.lineTo(r - 12, r); ctx.lineTo(r, r + 8); ctx.lineTo(r + 12, r); ctx.lineTo(r + 40, r);
  ctx.stroke();
}
