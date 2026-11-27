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
