// O que a simulação (sim.js, no Web Worker) e o desenho (life.js, na thread principal) dividem: parâmetros do
// painel, tabelas, país, plano dos semáforos, medidas dos veículos e o construtor de geometria. Sem three.js —
// roda igual no worker e na página.

export const MAXV = 10000; // teto de veículos (capacidade das malhas instanciadas)
// sombra de contato embaixo do veículo (life.js, shadowTex): a malha é escalada para SH_W × largura e SH_L × comprimento
export const SH_W = 1.0, SH_L = 0.97;
export const MAXT = 14, MAXC = 120; // composições de trem; vagões desenhados por tipo de trilho
export const LOD_NEAR = 170;        // até aqui o veículo é desenhado inteiro (rodas, vidros, sombra)

// veículos por km de faixa no pico, por classe
export const V_DENS = [20, 20, 22, 19, 12, 4.5, 1.5];
// peso de cada classe na escolha do caminho num cruzamento
export const ROUTE_W = [6, 5, 4, 3, 2, 0.8, 0];
// curva do dia (0–23 h): fração do pico
export const DAY_V = [0.10, 0.06, 0.05, 0.05, 0.08, 0.22, 0.55, 0.90, 1.0, 0.80, 0.70, 0.72, 0.78, 0.74, 0.72, 0.76, 0.86, 1.0, 0.98, 0.80, 0.58, 0.42, 0.30, 0.18];
export const END_V = [0.16, 0.12, 0.08, 0.06, 0.05, 0.07, 0.12, 0.22, 0.36, 0.50, 0.62, 0.70, 0.72, 0.68, 0.64, 0.64, 0.66, 0.68, 0.66, 0.60, 0.52, 0.44, 0.34, 0.24];
export const BUS_F = [0.15, 0.05, 0.03, 0.03, 0.2, 0.7, 1.0, 1.0, 1.0, 0.8, 0.7, 0.7, 0.7, 0.7, 0.7, 0.8, 0.9, 1.0, 1.0, 0.9, 0.7, 0.6, 0.45, 0.3];
export const TRUCK_F = [2.6, 2.8, 2.8, 2.6, 2.2, 1.4, 0.8, 0.5, 0.6, 0.9, 1.0, 1.0, 0.9, 1.0, 1.0, 0.9, 0.6, 0.4, 0.5, 0.8, 1.2, 1.8, 2.2, 2.5];

// parâmetros do painel de trânsito: { id, grupo, nome, descrição, faixa, padrão }. `sig` = muda o plano dos
// semáforos; `pool` = muda quantos veículos cabem (refaz a conta na hora); `world` = muda os blocos do mundo
export const TP_DEFS = [
  { id: 'density', group: 'Volume', name: 'Volume de trânsito', desc: 'multiplica a quantidade de veículos que a hora e as vias pedem', min: 0, max: 10, step: 0.05, def: 1, unit: '×', pool: 1 },
  { id: 'useHour', group: 'Volume', name: 'Seguir a hora do dia', desc: 'desligado, é sempre horário de pico', type: 'bool', def: true, pool: 1 },
  { id: 'maxVeh', group: 'Volume', name: 'Máximo de veículos', desc: 'teto de veículos simulados ao mesmo tempo', min: 20, max: MAXV, step: 10, def: 520, unit: '', pool: 1 },
  { id: 'radius', group: 'Volume', name: 'Raio da área viva', desc: 'distância da câmera até onde há trânsito (limitado aos blocos com rede de vias: ver "Zoom mínimo da rede"). Além de 1 km os veículos ficam mais esparsos com a distância, para o perto não esvaziar', min: 200, max: 10000, step: 50, def: 650, unit: ' m', pool: 1 },
  { id: 'netZ', group: 'Volume', name: 'Zoom mínimo da rede', desc: '16 = só os blocos detalhados (até ~1,4 km da câmera). 15, 14 e 13 montam a rede também nos blocos mais grossos, para ver trânsito de mais longe (~2,8 / ~5,6 / ~11 km), mas pesam mais: cada bloco grosso calcula as vias de uma área 4×, 16× ou 64× maior', min: 13, max: 16, step: 1, def: 16, unit: '', world: 1 },
  { id: 'mixCars', group: 'Frota', name: 'Carros', desc: 'peso dos carros e vans no sorteio de cada veículo novo', min: 0, max: 3, step: 0.05, def: 1, unit: '×' },
  { id: 'mixMotos', group: 'Frota', name: 'Motos', desc: 'peso das motos (sobre a proporção do país)', min: 0, max: 3, step: 0.05, def: 1, unit: '×' },
  { id: 'mixBus', group: 'Frota', name: 'Ônibus', desc: 'peso dos ônibus', min: 0, max: 3, step: 0.05, def: 1, unit: '×' },
  { id: 'mixTrucks', group: 'Frota', name: 'Caminhões', desc: 'peso dos caminhões e carretas', min: 0, max: 3, step: 0.05, def: 1, unit: '×' },
  { id: 'speed', group: 'Motoristas', name: 'Velocidade', desc: 'sobre a velocidade máxima de cada via', min: 0.3, max: 4, step: 0.05, def: 1, unit: '×' },
  { id: 'accel', group: 'Motoristas', name: 'Aceleração', desc: 'sobre a aceleração de cada tipo de veículo', min: 0.4, max: 2.5, step: 0.05, def: 1, unit: '×' },
  { id: 'gap', group: 'Motoristas', name: 'Distância do veículo da frente', desc: 'maior = mais espaço parado e freada mais cedo', min: 0.5, max: 3, step: 0.05, def: 1, unit: '×' },
  { id: 'yieldGap', group: 'Motoristas', name: 'Cautela nos cruzamentos', desc: 'folga de tempo exigida de quem vem na preferencial antes de entrar', min: 0.4, max: 2.5, step: 0.05, def: 1, unit: '×' },
  { id: 'laneChange', group: 'Motoristas', name: 'Troca de faixa', desc: 'numa fila com faixa livre ao lado, quem segue em frente sai da fila (quem vai virar fica na fila da conversão; a troca para virar continua valendo)', type: 'bool', def: true },
  { id: 'maxTurn', group: 'Motoristas', name: 'Conversão máxima', desc: 'maior ângulo de conversão num cruzamento; acima disso é retorno e fica proibido — inclusive o retorno em dois tempos pelo canteiro de uma avenida de pista dupla. 180° = retornos liberados', min: 90, max: 180, step: 5, def: 100, unit: '°' },
  { id: 'leftTurn', group: 'Motoristas', name: 'Permitir virar à esquerda em avenida', desc: 'desligado, é proibido virar à esquerda (à direita na mão inglesa) no cruzamento em que uma das vias tem 2 ou mais faixas por sentido: quem quer ir para lá segue em frente e contorna a quadra. Saídas, alças e o cruzamento sem outra opção continuam valendo', type: 'bool', def: false },
  { id: 'react', group: 'Motoristas', name: 'Tempo de reação', desc: 'tempo preso no trânsito até o motorista reconsiderar: trocar de faixa, buscar outra saída, aceitar brecha menor', min: 1, max: 30, step: 1, def: 4, unit: ' s' },
  { id: 'patience', group: 'Motoristas', name: 'Paciência', desc: 'tempo parado (fora do sinal) até o veículo ser retirado da rua', min: 20, max: 300, step: 5, def: 90, unit: ' s' },
  { id: 'keepClear', group: 'Motoristas', name: 'Não fechar o cruzamento', desc: 'com o trânsito parado do outro lado, o motorista espera na retenção (mesmo no verde) até caber inteiro depois do cruzamento', type: 'bool', def: true },
  { id: 'busStops', group: 'Motoristas', name: 'Paradas de ônibus', desc: 'ônibus param nos pontos de ônibus do mapa (onde o mapa não tem pontos, a cada poucas quadras)', type: 'bool', def: true },
  { id: 'driveFast', group: 'Modo dirigir', off: 'driveGTA', name: 'Acelerar acima do limite da via', desc: 'o veículo que você dirige passa do limite de velocidade: o teto é o do próprio veículo (~190 km/h no carro, ~220 na moto, ~110 no ônibus e no caminhão). Curva ainda freia, a não ser na direção livre', type: 'bool', def: false },
  { id: 'driveRed', group: 'Modo dirigir', off: 'driveGTA', name: 'Passar no sinal vermelho', desc: 'o semáforo não segura o veículo que você dirige; ele ainda espera quem já está atravessando o cruzamento', type: 'bool', def: false },
  { id: 'driveFree', group: 'Modo dirigir', off: 'driveGTA', name: 'Direção livre (sem freio automático)', desc: 'só você freia (S): o veículo não freia sozinho atrás de outro, no cruzamento, no sinal, no PARE nem na curva. Bateu, para. O limite da via continua valendo, a não ser com "Acelerar acima do limite"', type: 'bool', def: false },
  { id: 'driveOpp', group: 'Modo dirigir', off: 'driveGTA', name: 'Ultrapassar pela contramão sem restrição', desc: 'Q/E (para o lado do eixo) entra na contramão a qualquer hora: mesmo com alguém vindo de frente ou perto do cruzamento, e só volta quando você pedir (ou atravessando o cruzamento)', type: 'bool', def: false },
  { id: 'driveGTA', group: 'Modo GTA', name: 'Modo GTA (direção totalmente livre)', desc: 'o carro sai do trilho: A/D é o volante, W acelera, S freia e dá ré, Espaço é o freio de mão, Q/E liga a seta (esquerda/direita; desliga sozinha depois da curva, como num carro de verdade). Anda por onde quiser (calçada, praça, contramão) e bate nos outros veículos. Desligada, ele volta para a faixa ao passar por uma rua', type: 'bool', def: false },
  { id: 'driveSteer', group: 'Modo GTA', on: 'driveGTA', name: 'Sensibilidade do volante', desc: 'na direção totalmente livre: quanto e quão depressa o volante esterça. O volante já fica mais leve sozinho conforme a velocidade sobe (o quanto o pneu aguenta de curva). Menos que 1 é mais suave, mais que 1 vira mais fechado e mais rápido', min: 0.2, max: 2.1, step: 0.05, def: 1.15, unit: '×' },
  { id: 'driveSpeedLoss', group: 'Modo GTA', on: 'driveGTA', name: 'Perda de sensibilidade com a velocidade', desc: 'na direção totalmente livre: quanto o volante fica mais leve conforme a velocidade sobe (o ângulo máximo e a rapidez da esterçada). 0 = o volante é igual em qualquer velocidade; 1 = o quanto o pneu aguenta de curva; mais que 1 fica bem mais leve em alta', min: 0, max: 1.1, step: 0.05, def: 0.55, unit: '×' },
  { id: 'driveCurve', group: 'Modo GTA', on: 'driveGTA', name: 'Curva do volante', desc: 'como a esterçada cresce enquanto a tecla fica apertada: 1 é linear; maior começa suave (toque curto corrige pouco) e só chega ao máximo segurando; menor vira forte logo de cara', min: 0.3, max: 1.5, step: 0.1, def: 0.9, unit: '' },
  { id: 'driveAssist', group: 'Modo GTA', on: 'driveGTA', name: 'Ajuste fino na via', desc: 'na direção totalmente livre: sobre uma rua e quase no rumo dela, o volante só mantém a direção, paralelo à rua (inclusive nas curvas), sem puxar de volta para a faixa; esterçando, a correção some. Desligado, só você dirige', type: 'bool', def: true },
  { id: 'driveAssistK', group: 'Modo GTA', on: ['driveGTA', 'driveAssist'], name: 'Intensidade do ajuste fino', desc: 'quanto o ajuste fino segura a direção da rua: menos que 1 só dá uma ajuda leve, mais que 1 segura firme', min: 0.05, max: 1.35, step: 0.05, def: 0.7, unit: '×' },
  { id: 'soundVol', group: 'Som', name: 'Volume do som', desc: 'motores, pneus, buzinas, freios e trens, ouvidos da câmera (a camada "Som", em Trânsito, liga e desliga)', min: 0, max: 2, step: 0.05, def: 1, unit: '×' },
  { id: 'green', group: 'Semáforos', name: 'Tempo de verde', desc: 'sobre o verde de cada cruzamento (que depende das vias)', min: 0.3, max: 3, step: 0.05, def: 1, unit: '×', sig: 1 },
  { id: 'yellow', group: 'Semáforos', name: 'Amarelo', desc: 'duração do amarelo', min: 2, max: 8, step: 0.5, def: 4, unit: ' s', sig: 1 },
  { id: 'allRed', group: 'Semáforos', name: 'Vermelho geral', desc: 'todos fechados entre um tempo e outro, para esvaziar o cruzamento', min: 0, max: 6, step: 0.5, def: 2, unit: ' s', sig: 1 },
  { id: 'zebraBack', group: 'Cruzamentos', name: 'Recuo da faixa de pedestres', desc: 'metros a mais (ou a menos) entre a via cruzada e a faixa de pedestres; a linha de retenção e o semáforo recuam junto. 0 = encostada na esquina', min: -1.5, max: 12, step: 0.5, def: 0, unit: ' m', geo: 1 },
  { id: 'sigBack', group: 'Cruzamentos', name: 'Recuo do semáforo', desc: 'metros a mais (ou a menos) entre a faixa de pedestres e a linha de retenção dos braços com semáforo, onde ficam o poste e os veículos parados; nunca passa para cima da faixa', min: -1, max: 12, step: 0.5, def: 0, unit: ' m', geo: 1 },
  { id: 'trainHeadway', group: 'Trens e metrôs', name: 'Intervalo entre trens', desc: 'tempo entre uma composição e a próxima em cada via', min: 20, max: 300, step: 5, def: 90, unit: ' s' },
  { id: 'trainSpeed', group: 'Trens e metrôs', name: 'Velocidade dos trens', desc: 'sobre 72 km/h (trem), 61 km/h (metrô) e 32 km/h (bonde/VLT)', min: 0.3, max: 2, step: 0.05, def: 1, unit: '×' },
  { id: 'vlCount', group: 'Luzes dos veículos', name: 'Luzes de veículos', desc: 'quantas luzes de veículos iluminam a cena à noite (farol e traseira contam uma cada); menos = mais leve', min: 0, max: 120, step: 4, def: 120, unit: '' },
  { id: 'vlNear', group: 'Luzes dos veículos', name: 'Distância dos faróis', desc: 'até onde, da câmera, os faróis dos veículos iluminam a cena', min: 100, max: 2000, step: 50, def: 1200, unit: ' m' },
  { id: 'vlRear', group: 'Luzes dos veículos', name: 'Distância das lanternas', desc: 'até onde as lanternas, o freio e as setas de trás iluminam a cena (gastam uma luz a mais por veículo)', min: 0, max: 600, step: 10, def: 240, unit: ' m' },
  { id: 'litBehind', group: 'Luzes dos veículos', name: 'Faróis fora da vista', desc: 'à noite, até essa distância os veículos atrás e ao lado da câmera também iluminam (o farol acende antes de o carro aparecer)', min: 0, max: 400, step: 10, def: 140, unit: ' m' },
  { id: 'vlRange', group: 'Luzes dos veículos', name: 'Alcance do farol', desc: 'até onde o facho de cada farol chega', min: 40, max: 400, step: 10, def: 180, unit: ' m' },
  { id: 'vlHead', group: 'Luzes dos veículos', name: 'Força do farol', desc: 'intensidade do facho dos faróis', min: 0, max: 6000, step: 50, def: 2000, unit: '' },
  { id: 'vlTail', group: 'Luzes dos veículos', name: 'Lanterna', desc: 'luz vermelha da lanterna no chão atrás do veículo', min: 0, max: 20, step: 0.5, def: 3, unit: '' },
  { id: 'vlBrake', group: 'Luzes dos veículos', name: 'Freio', desc: 'luz vermelha do freio aceso', min: 0, max: 60, step: 1, def: 14, unit: '' },
  { id: 'vlSig', group: 'Luzes dos veículos', name: 'Seta', desc: 'luz âmbar das setas (frente e trás)', min: 0, max: 40, step: 0.5, def: 9, unit: '' },
  { id: 'vlSide', group: 'Luzes dos veículos', name: 'Seta lateral', desc: 'luz da seta pequena do lado, em relação à seta da frente', min: 0, max: 1, step: 0.05, def: 0.3, unit: '×' },
  { id: 'vlVar', group: 'Luzes dos veículos', name: 'Variação da força', desc: 'faróis mais fortes e mais fracos de um carro para outro (0,4 = de 0,55 a 1,35)', min: 0, max: 0.9, step: 0.05, def: 0.4, unit: '' },
  { id: 'vlTone', group: 'Luzes dos veículos', name: 'Variação do tom', desc: 'faróis de branco quente (halógeno) a branco frio (LED) de um carro para outro; 0 = todos iguais', min: 0, max: 1, step: 0.05, def: 1, unit: '×' },
  { id: 'vlAim', group: 'Luzes dos veículos', name: 'Variação da regulagem', desc: 'facho mais alto ou mais baixo, mais para um lado ou para o outro, de um carro para outro (1 = até ±0,7° de altura e ±1° de lado)', min: 0, max: 3, step: 0.1, def: 1, unit: '×' },
  { id: 'haloK', group: 'Luzes dos veículos', name: 'Halo das lâmpadas', desc: 'brilho em volta das lâmpadas acesas, à noite', min: 0, max: 3, step: 0.05, def: 1, unit: '×' },
  { id: 'haloFar', group: 'Luzes dos veículos', name: 'Halo ao fundo', desc: 'a cada tantos metros além de 15 m o halo perde força (menor = some mais rápido ao fundo)', min: 5, max: 300, step: 5, def: 40, unit: ' m' },
  { id: 'paint', group: 'Luzes dos veículos', name: 'Brilho da lataria', desc: 'verniz da pintura: reflexo do céu e brilho do sol e dos postes', min: 0, max: 2, step: 0.05, def: 1, unit: '×' },
  { id: 'slI', group: 'Luzes dos veículos', name: 'Luz dos postes', desc: 'intensidade da luz dos postes no chão', min: 0, max: 800, step: 10, def: 100, unit: '' },
  { id: 'slNear', group: 'Luzes dos veículos', name: 'Distância dos postes', desc: 'até onde, da câmera, os postes (os 32 mais perto) iluminam a cena', min: 50, max: 800, step: 10, def: 260, unit: ' m' },
  { id: 'timeScale', group: 'Simulação', name: 'Ritmo da simulação', desc: '0 = parada; 1 = tempo real', min: 0, max: 30, step: 0.25, def: 1, unit: '×' },
];
export const tpDefaults = () => Object.fromEntries(TP_DEFS.map((d) => [d.id, d.def]));

export const tab = (T, h) => { h = ((h % 24) + 24) % 24; const i = Math.floor(h), f = h - i; return T[i] + (T[(i + 1) % 24] - T[i]) * f; };

// cor '#rrggbb' (sRGB) → linear, como THREE.Color faz com o gerenciamento de cor ligado
export function hexLin(h) {
  const n = parseInt(h.slice(1), 16), f = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return [f((n >> 16) & 255), f((n >> 8) & 255), f(n & 255)];
}

// país pelo ponto do cenário (caixas aproximadas): mão, unidade, placas, frota
export function regionOf(lat, lng) {
  const B = (a, b, c, d) => lat >= a && lat <= b && lng >= c && lng <= d;
  const R = { id: 'eu', left: false, mph: false, rect: false, stop: 'STOP', limits: [110, 90, 50, 50, 50, 30, 50], moto: 0.05, taxi: '#e8c21a', bus: ['#c9cdd2', '#2c5fa8', '#d8d8d8'] };
  if (B(-34, 5.3, -74, -34.7)) Object.assign(R, { id: 'br', stop: 'PARE', limits: [90, 70, 50, 50, 40, 30, 50], moto: 0.2, taxi: '#f2f2f0', bus: ['#1d62b3', '#1f8a4c', '#c8102e', '#e8b40f', '#ef7d1a', '#6a2c8c', '#8a8d91'] });
  else if (B(14, 32.7, -118, -86)) Object.assign(R, { id: 'mx', stop: 'ALTO', limits: [110, 80, 60, 50, 40, 30, 50], moto: 0.12, taxi: '#e83c8c' });
  else if (B(-56, 14, -92, -34)) Object.assign(R, { id: 'la', stop: 'PARE', limits: [100, 80, 60, 50, 40, 30, 50], moto: 0.18, taxi: '#f0c419' });
  else if (B(24.5, 49.5, -125, -66)) Object.assign(R, { id: 'us', mph: true, rect: true, limits: [65, 55, 40, 35, 30, 25, 30], moto: 0.02, taxi: '#f7c81e', bus: ['#e9e9e6', '#2a62ac', '#d9dadc'] });
  else if (B(41.5, 72, -141, -52)) Object.assign(R, { id: 'ca', rect: true, limits: [100, 80, 60, 50, 50, 40, 50], moto: 0.02 });
  else if (B(49.8, 61, -10.8, 1.9)) Object.assign(R, { id: 'uk', left: true, mph: true, limits: [70, 60, 40, 30, 30, 20, 30], moto: 0.03, taxi: '#141414', bus: ['#d11f2a'], dd: true }); // a caixa pega a Irlanda também; dd = ônibus de dois andares
  else if (B(24, 46, 123, 146)) Object.assign(R, { id: 'jp', left: true, limits: [100, 60, 60, 50, 40, 30, 40], moto: 0.08, taxi: '#1b1b1b', bus: ['#e7e3d6', '#2f8f5b', '#c7d6e8'] });
  else if (B(-48, -9, 112, 180)) Object.assign(R, { id: 'au', left: true, limits: [110, 80, 60, 60, 50, 40, 50], moto: 0.03, taxi: '#f2f2f2' });
  else if (B(5, 37, 60.5, 97.5)) Object.assign(R, { id: 'in', left: true, limits: [100, 80, 60, 50, 40, 30, 40], moto: 0.38, taxi: '#f2c318' });
  else if (B(-11, 20.5, 95, 141) && !B(8.5, 20.5, 105.7, 141)) Object.assign(R, { id: 'sea', left: true, limits: [110, 90, 60, 50, 40, 30, 40], moto: 0.4, taxi: '#3aa0e0' });
  else if (B(-35, -8, 11, 41) || B(-12, 5, 29, 42)) Object.assign(R, { id: 'af', left: true, limits: [120, 100, 60, 60, 50, 40, 50], moto: 0.1, taxi: '#f1f1ef' });
  else if (B(22.1, 22.6, 113.8, 114.5)) Object.assign(R, { id: 'hk', left: true, limits: [110, 80, 50, 50, 50, 30, 50], taxi: '#c8102e', bus: ['#d11f2a', '#e8c21a'] });
  R.ms = R.limits.map((v) => (v * (R.mph ? 1.609 : 1)) / 3.6);
  R.side = R.left ? -1 : 1;
  R.speeds = [...new Set(R.limits)].sort((a, b) => a - b).slice(0, 11); // placas de velocidade do atlas
  return R;
}

// ------------------------------------------------------------------------------------------------ semáforos
// plano de um semáforo: verdes próprios do cruzamento (b0, b1) × o ajuste do painel
export function tuneCtl(c, TP) { c.g0 = c.b0 * TP.green; c.g1 = c.b1 * TP.green; c.Y = TP.yellow; c.AR = TP.allRed; c.cyc = c.g0 + c.g1 + 2 * (c.Y + c.AR); c.code = -1; }
// estado de um tempo do semáforo: 0 verde, 1 amarelo, 2 vermelho
export function sigState(ctl, ph, t) {
  if (ph < 0) return 0;
  const tt = (t + ctl.off) % ctl.cyc, s = ph === 0 ? 0 : ctl.g0 + ctl.Y + ctl.AR, g = ph === 0 ? ctl.g0 : ctl.g1;
  return tt < s ? 2 : tt < s + g ? 0 : tt < s + g + ctl.Y ? 1 : 2;
}
// amarelo ou vermelho geral logo depois do verde deste tempo (quem ficou esperando para virar conclui aqui)
export function sigClear(ctl, ph, t) {
  const tt = (t + ctl.off) % ctl.cyc, e = (ph === 0 ? 0 : ctl.g0 + ctl.Y + ctl.AR) + (ph === 0 ? ctl.g0 : ctl.g1);
  return tt >= e && tt < e + ctl.Y + ctl.AR;
}
export const LAMP = [[1.0, 0.07, 0.04], [1.0, 0.6, 0.04], [0.08, 1.0, 0.42]]; // vermelho, amarelo, verde (de cima para baixo)

// ------------------------------------------------------------------------------------------------ frota
// tipos de veículo: medidas, `wr`/`wb` (raio da roda e entre-eixos, m: giro e esterço das rodas, life.js), `ra` (do meio do veículo ao eixo de trás, m — o ponto em torno do qual ele vira; na carreta, que
// é uma peça só, um meio-termo), aceleração (m/s²), fator sobre a velocidade da via (a forma de cada um: life.js)
export const KIND = { hatch: 'cars', sedan: 'cars', suv: 'cars', pickup: 'cars', van: 'cars', bus: 'bus', truck: 'trucks', semi: 'trucks', moto: 'motos', motobox: 'motos' };
export const VTYPES = [
  { id: 'hatch', L: 3.9, W: 1.72, wr: 0.31, wb: 2.26, ra: 1, acc: 2.4, vf: 1 },
  { id: 'sedan', L: 4.5, W: 1.78, wr: 0.31, wb: 2.86, ra: 1.3, acc: 2.4, vf: 1 },
  { id: 'suv', L: 4.6, W: 1.86, wr: 0.36, wb: 2.96, ra: 1.35, acc: 2.3, vf: 1 },
  { id: 'pickup', L: 5.2, W: 1.9, wr: 0.38, wb: 3.56, ra: 1.65, acc: 2.1, vf: 0.97 },
  { id: 'van', L: 5.0, W: 1.95, wr: 0.34, wb: 3.1, ra: 1.55, acc: 1.9, vf: 0.95 },
  { id: 'bus', L: 12, W: 2.55, wr: 0.5, wb: 6.4, ra: 2.8, acc: 1.1, vf: 0.85 },
  { id: 'truck', L: 7.6, W: 2.4, wr: 0.5, wb: 4.35, ra: 1.9, acc: 1.0, vf: 0.82 },
  { id: 'semi', L: 15.5, W: 2.6, wr: 0.5, wb: 3.3, ra: 3.6, acc: 0.7, vf: 0.78, kp: 3.15, so: 1.7, sl: 5.9 },   // desenhado: só o cavalo
  { id: 'moto', L: 2.0, W: 0.75, wr: 0.3, wb: 1.34, ra: 0.66, acc: 3.2, vf: 1.08, moto: true },
  { id: 'motobox', L: 2.0, W: 0.75, wr: 0.3, wb: 1.34, ra: 0.66, acc: 3.0, vf: 1.05, moto: true },
  // a CARRETA da carreta: não é um veículo (não nasce, não conta), é a segunda peça de cada `semi`, com direção própria.
  // kp = do meio do conjunto ao pino de engate (m, para a frente): as duas peças são desenhadas com origem no pino.
  // so/sl = centro (a partir do pino) e comprimento da sombra de cada peça. Fica por último: não muda o índice dos outros.
  { id: 'trailer', part: 'semi', L: 15.5, W: 2.6, wr: 0.5, wb: 0, kp: 3.15, so: -4.85, sl: 12.1 },
];
export const CAR_COL = [['#e9e9e6', 30], ['#b9bcc0', 21], ['#101113', 17], ['#5b5f64', 14], ['#a3141a', 6], ['#1d3f7a', 5], ['#3b2416', 1.5], ['#c9b48a', 1.5], ['#2f5a3c', 1.2], ['#d4611c', 0.9], ['#e0b81c', 0.9], ['#7a1f3d', 1]];
export const TRUCK_COL = [['#ececea', 50], ['#b9bcc0', 10], ['#a3141a', 12], ['#1d3f7a', 12], ['#e0a41c', 6], ['#2f6a3c', 6], ['#e86a1c', 4]];
export const MOTO_COL = [['#101113', 30], ['#a3141a', 25], ['#1d3f7a', 14], ['#e9e9e6', 14], ['#d4611c', 8], ['#2f8a3c', 5], ['#e0b81c', 4]];

// trilho: 10 trem, 11 metrô, 12 bonde/VLT
export const RAILT = {
  10: { id: 'train', cars: 8, L: 21.5, W: 2.95, H: 3.8, fl: 1.05, v: 20, pal: ['#c9ccd0', '#b8232c', '#1d4f9c', '#d8d5cc', '#2e6b4a'] },
  11: { id: 'metro', cars: 6, L: 21, W: 2.8, H: 3.55, fl: 1.0, v: 17, pal: ['#c4c8cc', '#d7dade', '#1f5fae', '#c23a2b', '#e0b020'] },
  12: { id: 'tram', cars: 3, L: 11, W: 2.5, H: 3.3, fl: 0.4, v: 9, pal: ['#e8e6df', '#d9a514', '#2f7d4f', '#c0392b', '#2a6fb0'] },
};
export const RAIL_KEYS = [10, 11, 12];

// ------------------------------------------------------------------------------------------------ geometria
// construtor de geometria facetada: cada face recebe a direção "para fora" e acerta sozinha a ordem dos vértices.
// `arrays()` devolve os vetores crus (posição, normal, cor, uv): passam do worker para a página sem cópia.
export class GB {
  constructor(uv = false) { this.p = []; this.n = []; this.c = []; this.u = uv ? [] : null; }
  quad(a, b, c, d, out, col, uv) {
    let nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
    let ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    let nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    let V = [a, b, c, a, c, d], U = uv ? [uv[0], uv[1], uv[2], uv[0], uv[2], uv[3]] : null;
    if (out && nx * out[0] + ny * out[1] + nz * out[2] < 0) { V = [a, c, b, a, d, c]; if (U) U = [uv[0], uv[2], uv[1], uv[0], uv[3], uv[2]]; nx = -nx; ny = -ny; nz = -nz; }
    for (let i = 0; i < 6; i++) {
      this.p.push(V[i][0], V[i][1], V[i][2]); this.n.push(nx, ny, nz);
      const cc = Array.isArray(col[0]) ? col[[a, b, c, d].indexOf(V[i])] : col; this.c.push(cc[0], cc[1], cc[2]);
      if (this.u) this.u.push(U ? U[i][0] : 0, U ? U[i][1] : 0);
    }
    return this.p.length / 3 - 6;
  }
  // caixa orientada: centro, meias-medidas e eixos (padrão: os do mundo)
  box(cx, cy, cz, hx, hy, hz, col, ax = [1, 0, 0], ay = [0, 1, 0], az = [0, 0, 1]) {
    const P = (i, j, k) => [cx + ax[0] * hx * i + ay[0] * hy * j + az[0] * hz * k, cy + ax[1] * hx * i + ay[1] * hy * j + az[1] * hz * k, cz + ax[2] * hx * i + ay[2] * hy * j + az[2] * hz * k];
    const neg = (v) => [-v[0], -v[1], -v[2]];
    this.quad(P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), P(1, -1, 1), ax, col);
    this.quad(P(-1, -1, -1), P(-1, 1, -1), P(-1, 1, 1), P(-1, -1, 1), neg(ax), col);
    this.quad(P(-1, 1, -1), P(1, 1, -1), P(1, 1, 1), P(-1, 1, 1), ay, col);
    this.quad(P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), neg(ay), col);
    this.quad(P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), az, col);
    this.quad(P(-1, -1, -1), P(1, -1, -1), P(1, 1, -1), P(-1, 1, -1), neg(az), col);
  }
  // tronco de pirâmide simétrico em x: base (y0, meia largura x0, z da frente/de trás) e topo
  frustum(y0, x0, zf0, zb0, y1, x1, zf1, zb1, col) {
    const b = (sx, z) => [sx * x0, y0, z], t = (sx, z) => [sx * x1, y1, z];
    this.quad(b(-1, zf0), b(1, zf0), t(1, zf1), t(-1, zf1), [0, 0.3, 1], col);
    this.quad(b(-1, zb0), b(1, zb0), t(1, zb1), t(-1, zb1), [0, 0.3, -1], col);
    this.quad(b(1, zb0), b(1, zf0), t(1, zf1), t(1, zb1), [1, 0.3, 0], col);
    this.quad(b(-1, zb0), b(-1, zf0), t(-1, zf1), t(-1, zb1), [-1, 0.3, 0], col);
    this.quad(t(-1, zb1), t(1, zb1), t(1, zf1), t(-1, zf1), [0, 1, 0], col);
  }
  // roda: cilindro de 8 lados com o eixo em x
  wheel(cx, cy, cz, r, hw, col) {
    const N = 8, hub = [col[0] + 0.045, col[1] + 0.045, col[2] + 0.05];
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * 2 * Math.PI, a1 = ((i + 1) / N) * 2 * Math.PI, am = (a0 + a1) / 2;
      const y0 = cy + Math.cos(a0) * r, z0 = cz + Math.sin(a0) * r, y1 = cy + Math.cos(a1) * r, z1 = cz + Math.sin(a1) * r;
      this.quad([cx - hw, y0, z0], [cx + hw, y0, z0], [cx + hw, y1, z1], [cx - hw, y1, z1], [0, Math.cos(am), Math.sin(am)], col);
      for (const s of [-1, 1]) this.quad([cx + s * hw, cy, cz], [cx + s * hw, y0, z0], [cx + s * hw, y1, z1], [cx + s * hw, cy, cz], [s, 0, 0], hub);
    }
  }
  arrays() {
    if (!this.p.length) return null;
    return { p: new Float32Array(this.p), n: new Float32Array(this.n), c: new Float32Array(this.c), u: this.u ? new Float32Array(this.u) : null };
  }
}
export const WHITE = [1, 1, 1];

// pirâmide de visão (6 planos: normal x, y, z e constante, como THREE.Frustum) — a página manda, o worker usa
export class Frust {
  constructor() { this.P = new Float32Array(24); }
  set(a) { this.P.set(a); return this; }
  containsPoint(x, y, z) { const P = this.P; for (let i = 0; i < 24; i += 4) if (P[i] * x + P[i + 1] * y + P[i + 2] * z + P[i + 3] < 0) return false; return true; }
  intersectsSphere(x, y, z, r) { const P = this.P; for (let i = 0; i < 24; i += 4) if (P[i] * x + P[i + 1] * y + P[i + 2] * z + P[i + 3] < -r) return false; return true; }
}
