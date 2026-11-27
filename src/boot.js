// Escolhe o motor: ?engine=old abre o antigo (MapLibre + camada 3D), senão o novo (three.js puro).
const old = new URLSearchParams(location.search).get('engine') === 'old';
import(old ? './main.js' : './app.js');
