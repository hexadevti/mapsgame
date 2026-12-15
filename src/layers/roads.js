import { trafficDebug } from '../life/life.js';
// Camada "Ruas realistas": troca as ruas simples dos blocos próximos (z16) pelas do módulo engine/roads.js
// (asfalto escuro com sinalização, pontes/viadutos com laje e pilares, rampas, túneis com trincheira).
// Ligar/desligar refaz só os blocos próximos, aos poucos, sem apagar a tela.

export const roadsLayer = {
  id: 'roads', group: 'Vias', name: 'Ruas realistas',
  desc: 'asfalto com faixas; pontes e viadutos com laje, guarda-corpo e pilares; rampas de acesso; túneis com trincheira e emboque',
  enable: ({ world }) => world.setOption('realRoads', true),
  disable: ({ world }) => world.setOption('realRoads', false),
};

// Camada "Mapa das vias" (depuração): o dado de origem das ruas realistas (eixos do tile vetorial, como vêm)
// desenhado por cima do 3D nos blocos próximos, para comparar o que o mapa diz com o que foi montado.
// Como a depuração do trânsito (abaixo), fica fora da lista de camadas: o controle está no painel de trânsito.
export const roadMapLayer = {
  id: 'roadmap', hidden: true, group: 'Trânsito', name: 'Mapa das vias', short: 'eixos do mapa de origem por cima do 3D, na cor do tipo de via', default: false,
  desc: 'eixos do mapa por cima do 3D: vermelho expressa, laranja primária, amarelo secundária, branco local, cinza serviço, verde alça, rosa ponte, azul túnel, roxo trilho; quadrado = vértice do dado, seta = mão única',
  enable: ({ world }) => world.setOption('roadMap', true),
  disable: ({ world }) => world.setOption('roadMap', false),
};

// Depuração do trânsito por cima do 3D. É uma camada como as outras (estado salvo, atualizada a cada quadro), mas
// não aparece na lista de camadas: quem liga e desliga é o painel de controle de trânsito (life/traffic-panel.js).
export const trafficDebugLayer = {
  id: 'trafficdbg', hidden: true, group: 'Trânsito', name: 'Depuração do trânsito', short: 'semáforos ao vivo, PARE, preferência, retenções e nós, por cima do 3D', default: false,
  desc: 'por cima do 3D: barra e disco na cor do semáforo agora (1 traço = tempo da via principal, 2 = da transversal), barra azul = trecho interno sempre livre, octógono = PARE, triângulo = dê a preferência, barra branca = linha de retenção, quadrado amarelo = ponto de ônibus do mapa (ligado à barra amarela onde o ônibus para), contorno magenta = faixa de pedestres, ponto do nó ciano/laranja/branco = semáforo/preferência/sem controle, linhas cianas = nós do mesmo semáforo',
  enable: (ctx) => trafficDebug.enable(ctx),
  disable: () => trafficDebug.disable(),
  update: (ctx, dt) => trafficDebug.update(ctx, dt),
};

// Camadas "Tipos de via": uma por tipo de via do mapa. Desligada, as vias daquele tipo não são construídas (nem
// pintadas, nem entram no trânsito): serve para isolar um tipo e ver como cada um é montado. Uma via tem um tipo
// pela classe e pode ter outro pela estrutura (alça, ponte, túnel); basta um deles desligado para ela sair.
export const roadTypeLayers = [
  ['express', 'Expressas', 'vias expressas e rodovias (motorway, trunk)', '#e02020'],
  ['primary', 'Primárias', 'avenidas principais (primary)', '#ff8c1a'],
  ['secondary', 'Secundárias', 'avenidas e coletoras (secondary)', '#ffd21a'],
  ['local', 'Locais', 'ruas de bairro (tertiary, minor)', '#ffffff'],
  ['service', 'Serviço e caminhos', 'acessos, estacionamentos, trilhas e calçadões (service, track, path)', '#9a9a9a'],
  ['ramp', 'Alças', 'alças e ramos de acesso, de qualquer classe', '#30d040'],
  ['bridge', 'Pontes e viadutos', 'trechos em ponte ou viaduto, de qualquer classe', '#ff30d0'],
  ['tunnel', 'Túneis', 'trechos em túnel, de qualquer classe', '#00c8ff'],
  ['rail', 'Trilhos', 'trem e metrô (rail, transit)', '#7030c0'],
].map(([cat, name, desc, color]) => ({
  id: 'roadtype-' + cat, group: 'Vias', parent: 'roads', color, name, desc, // color = a do tipo no "Mapa das vias"
  enable: ({ world }) => world.setRoadType(cat, true),
  disable: ({ world }) => world.setRoadType(cat, false),
}));

// Camada "Leito dos rios": o relevo afunda sob rios, canais e lagos (margem em rampa), então a água corre
// abaixo do nível das ruas e as pontes passam por cima com vão livre de verdade. Refaz todos os blocos.
export const riverBedLayer = {
  id: 'riverbeds', group: 'Terreno e água', name: 'Leito dos rios',
  desc: 'rios, canais e lagos ficam num leito rebaixado, abaixo das ruas e das pontes',
  enable: ({ world }) => world.setOption('riverBeds', true),
  disable: ({ world }) => world.setOption('riverBeds', false),
};

// Camada "Aeroportos": pistas, taxiways, pátios e helipontos do mapa (engine/airport.js), com a sinalização
// horizontal da ICAO (cabeceira, números, eixo, ponto de visada, zona de toque) e o relevo aplainado sob a pista.
export const airportLayer = {
  id: 'airports', group: 'Vias', name: 'Aeroportos',
  desc: 'pistas de pouso com números e faixas, taxiways, pátios e helipontos',
  enable: ({ world }) => world.setOption('airports', true),
  disable: ({ world }) => world.setOption('airports', false),
};

// Camada "Calçada": faixa de concreto de 2 m na borda do asfalto, só pintada no chão, com buraco redondo ou
// quadrado em volta das árvores; some onde a foto de satélite mostra beira de mato/terra (engine/sidewalk.js).
// Montada no worker dos blocos z16 (result.walk) e desenhada pelo motor com matWalk (engine/world.js).
export const sidewalkLayer = {
  id: 'sidewalk', group: 'Vias', parent: 'roads', name: 'Calçada', default: true,
  desc: 'calçada de 2 m com buraco nas árvores; chão dos quarteirões em gramado ou concreto; jardins na frente dos lotes',
  enable: ({ world }) => world.setOption('sidewalk', true),
  disable: ({ world }) => world.setOption('sidewalk', false),
};

// Camada "Vegetação (satélite)": nas áreas verdes do mapa, a foto de satélite (Esri World Imagery) diz onde há
// copa de árvore, gramado, terra e trilha. O chão é pintado assim e as copas viram uma manta 3D na altura das
// árvores (calombos do tamanho de copas, cor da foto). Refaz os blocos de z14 em diante.
export const vegLayer = {
  id: 'satveg', group: 'Vegetação', name: 'Vegetação (satélite)',
  desc: 'áreas verdes pela foto de satélite: copas em 3D onde há árvores, gramado, terra e trilhas no chão',
  enable: ({ world }) => world.setOption('satVeg', true),
  disable: ({ world }) => world.setOption('satVeg', false),
};

// Camada "Gramados pela foto": no chão livre (sem prédio, via, água nem área verde: quintais, pátios, calçadões,
// terrenos) a foto de satélite só é lida, nunca estampada. Só o que é claramente planta vira gramado, com árvores e
// arbustos 3D; o resto fica com a cor do mapa. Refaz z14+.
export const satGroundLayer = {
  id: 'satground', group: 'Vegetação', name: 'Gramados pela foto',
  desc: 'espaços livres entre prédios e ruas: gramado e plantas 3D onde a foto de satélite mostra verde',
  enable: ({ world }) => world.setOption('satGround', true),
  disable: ({ world }) => world.setOption('satGround', false),
};
