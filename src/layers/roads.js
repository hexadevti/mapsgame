// Camada "Ruas realistas": troca as ruas simples dos blocos próximos (z16) pelas do módulo engine/roads.js
// (asfalto escuro com sinalização, pontes/viadutos com laje e pilares, rampas, túneis com trincheira).
// Ligar/desligar refaz só os blocos próximos, aos poucos, sem apagar a tela.

export const roadsLayer = {
  id: 'roads', group: 'Mundo', name: 'Ruas realistas',
  desc: 'asfalto com faixas; pontes e viadutos com laje, guarda-corpo e pilares; rampas de acesso; túneis com trincheira e emboque',
  enable: ({ world }) => world.setOption('realRoads', true),
  disable: ({ world }) => world.setOption('realRoads', false),
};

// Camada "Leito dos rios": o relevo afunda sob rios, canais e lagos (margem em rampa), então a água corre
// abaixo do nível das ruas e as pontes passam por cima com vão livre de verdade. Refaz todos os blocos.
export const riverBedLayer = {
  id: 'riverbeds', group: 'Mundo', name: 'Leito dos rios',
  desc: 'rios, canais e lagos ficam num leito rebaixado, abaixo das ruas e das pontes',
  enable: ({ world }) => world.setOption('riverBeds', true),
  disable: ({ world }) => world.setOption('riverBeds', false),
};

// Camada "Vegetação (satélite)": nas áreas verdes do mapa, a foto de satélite (Esri World Imagery) diz onde há
// copa de árvore, gramado, terra e trilha. O chão é pintado assim e as copas viram uma manta 3D na altura das
// árvores (calombos do tamanho de copas, cor da foto). Refaz os blocos de z14 em diante.
export const vegLayer = {
  id: 'satveg', group: 'Mundo', name: 'Vegetação (satélite)',
  desc: 'áreas verdes pela foto de satélite: copas em 3D onde há árvores, gramado, terra e trilhas no chão',
  enable: ({ world }) => world.setOption('satVeg', true),
  disable: ({ world }) => world.setOption('satVeg', false),
};

// Camada "Chão pela foto": no chão livre (sem prédio, via, água nem área verde: quintais, pátios, calçadões,
// terrenos) a foto de satélite só é lida, nunca estampada. Verde de planta vira árvores e arbustos 3D sobre
// calçada cinza; as outras cores viram pisos de cor lisa (concreto, cerâmica, pedra, terra). Refaz z14+.
export const satGroundLayer = {
  id: 'satground', group: 'Mundo', name: 'Chão pela foto',
  desc: 'espaços livres entre prédios e ruas: plantas 3D e pisos nas cores lidas da foto de satélite',
  enable: ({ world }) => world.setOption('satGround', true),
  disable: ({ world }) => world.setOption('satGround', false),
};
