// Grupo "Dados do OSM": um interruptor por categoria dos tiles vetoriais (engine/osm.js), para avaliar o que
// vale mostrar. Desligar esconde a categoria em todos os blocos (refeitos aos poucos).
import { OSM_CATS } from '../engine/osm.js';

export const osmLayers = OSM_CATS.map((c) => ({
  id: `osm-${c.id}`, group: `Dados do OSM/${c.group}`, name: c.name, desc: c.desc, default: true,
  enable: ({ world }) => world.setHidden(c.id, false),
  disable: ({ world }) => world.setHidden(c.id, true),
}));
