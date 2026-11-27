// Teclado -> eixos de controle (-1..1)
const pressed = new Set();
let invertPitch = false;

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  pressed.add(e.code);
  if (e.code === 'KeyI') invertPitch = !invertPitch;
  if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
});
window.addEventListener('keyup', (e) => pressed.delete(e.code));
window.addEventListener('blur', () => pressed.clear());

const axis = (neg, pos) => (pressed.has(pos) ? 1 : 0) - (pressed.has(neg) ? 1 : 0);

export function readInput() {
  // Seta para baixo = puxar o manche = nariz para cima (padrão de simulador)
  let pitch = axis('ArrowUp', 'ArrowDown');
  if (invertPitch) pitch = -pitch;
  return {
    throttle: axis('KeyS', 'KeyW'),
    pitch,
    roll: axis('ArrowLeft', 'ArrowRight'),
    yaw: axis('KeyA', 'KeyD'),
  };
}

export function readCarInput() {
  return {
    throttle: pressed.has('KeyW') || pressed.has('ArrowUp'),
    brake: pressed.has('KeyS') || pressed.has('ArrowDown'),
    steer: ((pressed.has('KeyD') || pressed.has('ArrowRight')) ? 1 : 0) - ((pressed.has('KeyA') || pressed.has('ArrowLeft')) ? 1 : 0),
    handbrake: pressed.has('Space'),
  };
}
