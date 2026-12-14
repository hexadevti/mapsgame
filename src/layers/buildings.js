// Camada "Altura estimada": prédios sem dado de altura no mapa (que saem todos com 5 m) ganham uma altura
// deduzida dos vizinhos parecidos que têm dado (engine/heights.js). Onde o mapa já traz as alturas (São Paulo,
// Nova York, Los Angeles) nada muda. Ligar/desligar refaz os blocos com prédios, aos poucos.

export const heightsLayer = {
  id: 'estheights', group: 'Prédios', name: 'Altura estimada',
  desc: 'prédios sem altura no mapa deixam de ser caixas de 5 m: a altura vem dos vizinhos parecidos',
  enable: ({ world }) => world.setOption('estHeights', true),
  disable: ({ world }) => world.setOption('estHeights', false),
};

export const overtureLayer = {
  id: 'overture', group: 'Prédios', name: 'Prédios Overture', default: false,
  desc: 'prédios do Overture Maps no lugar dos do OpenStreetMap: mais plantas e outras fontes de altura',
  enable: ({ world }) => world.setOption('overture', true),
  disable: ({ world }) => world.setOption('overture', false),
};
