// Painel do modo carro
const $ = (id) => document.getElementById(id);
const el = {
  hud: $('car-hud'),
  speed: $('car-speed'),
  gear: $('car-gear'),
  street: $('car-street'),
  city: $('car-city'),
  limit: $('car-limit'),
  limitVal: $('car-limit-val'),
  warning: $('car-warning'),
};

export function showCarHud(show) {
  el.hud.classList.toggle('hidden', !show);
}

export function setCarCityLabel(text) {
  el.city.textContent = text;
}

export function updateCarHud(car, { loadingArea = false, thirdPerson = false } = {}) {
  const kmh = Math.round(Math.abs(car.speed) * 3.6);
  el.speed.textContent = kmh;
  el.gear.textContent = car.speed < -0.3 ? 'R' : Math.abs(car.speed) < 0.3 ? 'N' : 'D';
  const road = car.road;
  el.street.textContent = road ? (road.name || (road.kind === 'path' ? 'Caminho' : 'Rua sem nome')) : 'Fora da via';
  const limit = road?.maxspeed;
  el.limit.classList.toggle('hidden', !limit);
  if (limit) el.limitVal.textContent = limit;
  el.speed.parentElement.classList.toggle('over', !!limit && kmh > limit + 5);

  let warning = '';
  if (car.blocked < 0.8) warning = 'BATIDA!';
  else if (loadingArea) warning = 'Carregando mais ruas…';
  el.warning.textContent = warning;
  el.warning.classList.toggle('info', warning !== 'BATIDA!');
  el.hud.classList.toggle('third', thirdPerson);
}
