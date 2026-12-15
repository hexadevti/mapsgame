// Modelos low-poly das espécies de árvore e das plantas baixas (ordem de TREE e PLANT em engine/biome.js).
// Faces chapadas, cor por vértice (linear). Escala 1 = árvore adulta média: copa de ~4,8 m de diâmetro (o tamanho
// que vegetation.js/singleTrees mede na foto); cada espécie tem a altura e a silhueta dela. Planta baixa na escala 1:
// ~1,6 m de largura. Tudo apoiado no chão em y = 0.

import * as THREE from 'three';

// ------------------------------------------------------------------ cores (lineares)
const BARK = [0.3, 0.2, 0.13], BARK_D = [0.2, 0.14, 0.09], BARK_P = [0.42, 0.34, 0.24], BIRCH = [0.74, 0.72, 0.66], EUC = [0.6, 0.55, 0.47];
const LEAF = [0.2, 0.36, 0.13], LEAF_L = [0.26, 0.42, 0.15], LEAF_D = [0.09, 0.23, 0.06], CONIF = [0.06, 0.18, 0.09], CONIF_L = [0.09, 0.22, 0.1];
const OLIVE = [0.3, 0.36, 0.23], DRY = [0.24, 0.32, 0.11], PALM = [0.2, 0.4, 0.1], EUCL = [0.21, 0.31, 0.21];
const PINK = [0.55, 0.32, 0.38], YELLOW = [0.6, 0.48, 0.12], PURPLE = [0.36, 0.3, 0.5], PETAL = [0.92, 0.92, 0.92];   // floridas em tom suave

// ------------------------------------------------------------------ peças
const flat = (g) => (g.index ? g.toNonIndexed() : g);
/** cilindro de pé em (x, y, z) com a base na altura y; tilt = inclinação (rad) em torno de z e de x */
function cyl(rt, rb, h, seg, x, y, z, tz = 0, tx = 0) {
  const g = flat(new THREE.CylinderGeometry(rt, rb, h, seg, 1));
  g.translate(0, h / 2, 0); if (tz) g.rotateZ(tz); if (tx) g.rotateX(tx); g.translate(x, y, z);
  return g;
}
function ico(r, x, y, z, sx = 1, sy = 1, sz = 1, det = 0) {
  const g = flat(new THREE.IcosahedronGeometry(r, det));
  g.scale(sx, sy, sz); g.translate(x, y, z);
  return g;
}
function oct(r, x, y, z) { const g = flat(new THREE.OctahedronGeometry(r, 0)); g.translate(x, y, z); return g; }
function cone(r, h, seg, x, y, z) { const g = flat(new THREE.ConeGeometry(r, h, seg, 1)); g.translate(x, y + h / 2, z); return g; }
/** folha / fronde: losango achatado de comprimento len saindo de (0, y, 0) no rumo ang, caindo droop rad */
function leaf(len, w, ang, droop, y, x0 = 0, z0 = 0) {
  const g = flat(new THREE.OctahedronGeometry(1, 0));
  g.scale(len / 2, 0.05 + w * 0.06, w / 2); g.translate(len / 2, 0, 0);
  g.rotateZ(-droop); g.rotateY(ang); g.translate(x0, y, z0);
  return g;
}
/** espinho / lâmina: cone fino inclinado para fora (tilt rad) no rumo ang */
function blade(r, h, ang, tilt, y = 0) {
  const g = flat(new THREE.ConeGeometry(r, h, 3, 1)); g.translate(0, h / 2, 0);
  g.rotateZ(-tilt); g.rotateY(ang); g.translate(0, y, 0);
  return g;
}
const ring = (n, f) => Array.from({ length: n }, (_, i) => f((i / n) * Math.PI * 2 + (i % 2) * 0.2, i));

/** Junta partes (geometria, cor) numa só geometria com cor por vértice. */
export function coloredGeometry(parts) {
  let total = 0;
  for (const [g] of parts) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3), nrm = new Float32Array(total * 3), col = new Float32Array(total * 3);
  let o = 0;
  for (const [g, c] of parts) {
    g.computeVertexNormals();
    pos.set(g.attributes.position.array, o * 3);
    nrm.set(g.attributes.normal.array, o * 3);
    for (let i = 0; i < g.attributes.position.count; i++) col.set(c, (o + i) * 3);
    o += g.attributes.position.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  return geo;
}
const C = (...parts) => coloredGeometry(parts);
const flowering = (fc) => C(
  [cyl(0.2, 0.3, 3.2, 5, 0, 0, 0), BARK_D], [cyl(0.09, 0.13, 1.8, 4, 0, 2.8, 0, 0.6), BARK_D], [cyl(0.09, 0.13, 1.8, 4, 0, 2.8, 0, -0.55, 0.3), BARK_D],
  [ico(2.1, 0, 5, 0, 1, 0.8, 1), LEAF], [ico(1.4, 1.4, 4.5, 0.6, 1, 0.8, 1), fc], [ico(1.3, -1.3, 4.6, -0.5, 1, 0.8, 1), LEAF], [ico(1.0, 0.2, 6.2, -0.6), fc],
);

/** Árvores, na ordem de TREE. crownR = raio da copa na escala 1 (sombra de contato). */
export function makeTreeGeometries() {
  const palmTop = (x, y, n, len, d0, d1, col) => ring(n, (a, i) => [leaf(len, 0.7, a, d0 + (d1 - d0) * ((i * 7) % n) / n, y, x, 0), col]);
  const geos = [
    // 0 BROAD: folhosa redonda
    C([cyl(0.22, 0.32, 2.6, 5, 0, 0, 0), BARK], [ico(2.4, 0, 4.6, 0, 1, 1.15, 1), LEAF], [ico(1.4, 1.1, 5.9, 0.5), LEAF_L]),
    // 1 WIDE: copa larga e baixa (carvalho, figueira, sibipiruna)
    C([cyl(0.3, 0.45, 2.3, 5, 0, 0, 0), BARK], [cyl(0.12, 0.2, 2.2, 4, 0, 2, 0, 0.8), BARK], [cyl(0.12, 0.2, 2.2, 4, 0, 2, 0, -0.8), BARK],
      [ico(1.9, 1.3, 4.1, 0, 1, 0.65, 1), LEAF], [ico(1.9, -1.2, 4, 0.5, 1, 0.65, 1), LEAF], [ico(1.7, 0, 4.4, -1.1, 1, 0.65, 1), LEAF_L], [ico(1.6, 0, 5, 0.4, 1, 0.7, 1), LEAF]),
    // 2 SPRUCE: conífera em cone (abeto, espruce)
    C([cyl(0.15, 0.25, 1.6, 5, 0, 0, 0), BARK_D], [cone(2.3, 3.8, 7, 0, 1.2, 0), CONIF], [cone(1.8, 3.4, 7, 0, 3.4, 0), CONIF_L], [cone(1.25, 3, 6, 0, 5.4, 0), CONIF], [cone(0.7, 2.4, 5, 0, 7.3, 0), CONIF_L]),
    // 3 PINE: tronco alto, copa irregular lá em cima
    C([cyl(0.17, 0.3, 8.2, 5, 0, 0, 0, 0.04), BARK], [ico(1.7, 0.6, 8.7, 0, 1, 0.55, 1), CONIF_L], [ico(1.3, -0.9, 8.2, 0.5, 1, 0.6, 1), CONIF], [ico(1.1, 0, 9.4, -0.4, 1, 0.6, 1), CONIF_L], [ico(0.9, -0.3, 7.3, -0.8, 1, 0.6, 1), CONIF]),
    // 4 STONEPINE: pinheiro-manso, guarda-chuva
    C([cyl(0.2, 0.34, 5.6, 5, 0, 0, 0, 0.12), BARK], [ico(2.6, 0.5, 6.4, 0, 1, 0.36, 1), CONIF_L], [ico(1.6, -1.3, 6.1, 0.8, 1, 0.4, 1), CONIF]),
    // 5 CYPRESS: colunar (cipreste, tuia)
    C([cyl(0.15, 0.2, 0.8, 5, 0, 0, 0), BARK_D], [ico(1, 0, 4.6, 0, 0.95, 4.2, 0.95, 1), CONIF], [ico(0.7, 0.25, 6.6, 0.15, 1, 2.5, 1), CONIF_L]),
    // 6 BIRCH: bétula, tronco branco fino
    C([cyl(0.11, 0.18, 6.8, 5, 0, 0, 0, 0.03), BIRCH], [ico(1.7, 0, 6.8, 0, 1, 1.5, 1), LEAF_L], [ico(1.1, 0.7, 8.6, 0.2), LEAF_L], [ico(1, -0.6, 5.6, 0.4), LEAF]),
    // 7 PALM: coqueiro / palmeira-imperial, alta e fina, fronde caída
    C([cyl(0.18, 0.23, 3.7, 6, 0, 0, 0), BARK_P], [cyl(0.15, 0.18, 3.7, 6, 0, 3.6, 0, -0.07), BARK_P], [cyl(0.13, 0.15, 3.5, 6, 0.26, 7.2, 0, -0.12), BARK_P],
      [ico(0.45, 0.68, 10.6, 0, 1, 1.3, 1), PALM], ...palmTop(0.68, 10.7, 9, 3, 0.25, 0.85, PALM), [ico(0.3, 0.6, 10.1, 0.25), BARK_D]),
    // 8 DATEPALM: tamareira / palmeira mais grossa e baixa, fronde em leque
    C([cyl(0.3, 0.38, 5.6, 7, 0, 0, 0), BARK_P], [ico(0.6, 0, 5.8, 0, 1, 1, 1), DRY], ...palmTop(0, 6, 13, 2.7, -0.45, 0.55, PALM)),
    // 9 ACACIA: guarda-chuva da savana
    C([cyl(0.17, 0.27, 2.3, 5, 0, 0, 0), BARK_D], [cyl(0.09, 0.15, 2.3, 4, 0, 2.1, 0, 0.55), BARK_D], [cyl(0.09, 0.15, 2.3, 4, 0, 2.1, 0, -0.5, 0.25), BARK_D],
      [ico(2.8, 0, 4.4, 0, 1, 0.2, 1), DRY], [ico(1.8, 1.5, 4.1, 0.9, 1, 0.24, 1), DRY], [ico(1.5, -1.6, 4.2, -0.6, 1, 0.24, 1), LEAF]),
    // 10 EMERGENT: árvore alta da floresta tropical, sapopemas e copa larga lá em cima
    C([cone(1.1, 2, 5, 0, 0, 0), BARK_P], [cyl(0.32, 0.55, 12, 6, 0, 0, 0), BARK_P], [cyl(0.12, 0.2, 3, 4, 0, 11, 0, 0.7), BARK_P], [cyl(0.12, 0.2, 3, 4, 0, 11, 0, -0.7, 0.3), BARK_P],
      [ico(3, 0, 13.6, 0, 1, 0.45, 1), LEAF_D], [ico(2.2, 2.1, 13, 1, 1, 0.5, 1), LEAF], [ico(2, -2, 13.2, -1, 1, 0.5, 1), LEAF_D], [ico(1.6, 0.4, 14.6, -0.5, 1, 0.6, 1), LEAF]),
    // 11 IPE_PINK (ipê-rosa, cerejeira), 12 IPE_YELLOW (ipê-amarelo), 13 JACARANDA: floridas
    flowering(PINK), flowering(YELLOW), flowering(PURPLE),
    // 14 EUCALYPT: tronco alto e claro, copa rala acinzentada
    C([cyl(0.15, 0.3, 11, 6, 0, 0, 0, 0.03), EUC], [cyl(0.07, 0.12, 2.6, 4, 0.3, 8.5, 0, 0.6), EUC],
      [ico(1.4, 0.7, 10.8, 0, 1, 0.75, 1), EUCL], [ico(1.2, -0.9, 11.8, 0.4, 1, 0.8, 1), EUCL], [ico(1, 0.3, 12.9, -0.6), EUCL], [ico(0.9, 1.6, 9.6, -0.8, 1, 0.8, 1), EUCL]),
    // 15 OLIVE: oliveira, tronco torto e copa baixa cinza-esverdeada
    C([cyl(0.16, 0.28, 1.7, 5, 0, 0, 0, 0.35), BARK_D], [cyl(0.14, 0.24, 1.6, 5, 0, 0, 0, -0.4, 0.2), BARK_D],
      [ico(1.9, 0.4, 2.9, 0, 1, 0.6, 1), OLIVE], [ico(1.5, -1, 2.7, 0.5, 1, 0.6, 1), OLIVE], [ico(1.2, 0, 3.5, -0.6, 1, 0.6, 1), [0.34, 0.4, 0.27]]),
    // 16 CERRADO: árvore baixa e retorcida (pequizeiro, barbatimão, algaroba)
    C([cyl(0.13, 0.2, 1.4, 5, 0, 0, 0, 0.3), BARK_D], [cyl(0.1, 0.13, 1.4, 4, -0.38, 1.25, 0, -0.5), BARK_D], [cyl(0.08, 0.11, 1.2, 4, -0.3, 1.2, 0, 0.6, 0.4), BARK_D],
      [ico(1.3, 0.4, 3, 0.2, 1, 0.55, 1), DRY], [ico(1, -0.9, 2.6, -0.3, 1, 0.6, 1), DRY], [ico(0.8, 0.9, 2.4, -0.7, 1, 0.6, 1), LEAF]),
    // 17 MANGO: mangueira / oiti, copa densa escura até baixo
    C([cyl(0.3, 0.42, 2.1, 6, 0, 0, 0), BARK_D], [ico(2.6, 0, 4.6, 0, 1, 0.82, 1, 1), LEAF_D], [ico(1.3, 1.6, 4, 0.8), LEAF_D]),
    // 18 MAPLE: bordo / tília, copa oval
    C([cyl(0.2, 0.3, 3, 5, 0, 0, 0), BARK], [ico(2.3, 0, 5.3, 0, 1, 1.05, 1), [0.22, 0.37, 0.1]], [ico(1.4, 0.9, 6.6, -0.4), [0.26, 0.39, 0.11]]),
  ];
  const crownR = [2.4, 3, 2.3, 1.8, 2.8, 1, 1.7, 3, 2.7, 3, 3.5, 2.3, 2.3, 2.3, 1.8, 2.2, 1.6, 2.7, 2.3];
  return { geos, crownR };
}

/** Plantas baixas, na ordem de PLANT. */
export function makePlantGeometries() {
  const dots = (n, r, y, rr, col) => ring(n, (a, i) => [oct(r, Math.cos(a) * rr * (0.7 + 0.3 * (i % 2)), y + 0.08 * (i % 3), Math.sin(a) * rr * (0.7 + 0.3 * (i % 2))), col]);
  return [
    // 0 BUSH: moita arredondada
    C([ico(0.8, 0, 0.42, 0, 1, 0.62, 1), [0.24, 0.4, 0.15]], [ico(0.5, 0.45, 0.35, 0.2), [0.28, 0.44, 0.17]]),
    // 1 FLOWERS: arbusto florido (azaleia, hibisco, buganvília) — pétalas claras tingidas pela cor da instância
    C([ico(0.75, 0, 0.5, 0, 1, 0.7, 1), [0.2, 0.36, 0.13]], ...dots(6, 0.17, 0.75, 0.55, PETAL), [ico(0.18, 0, 0.98, 0), PETAL]),
    // 2 BED: canteiro de flores baixo
    C([ico(0.8, 0, 0.12, 0, 1, 0.28, 1), [0.22, 0.38, 0.14]], ...dots(8, 0.13, 0.28, 0.55, PETAL), [ico(0.13, 0, 0.32, 0), PETAL]),
    // 3 FERN: samambaia
    C([ico(0.18, 0, 0.15, 0), [0.14, 0.3, 0.08]], ...ring(8, (a, i) => [leaf(0.95, 0.3, a, -0.55 + 0.9 * ((i * 3) % 8) / 8, 0.2), [0.15, 0.36, 0.09]])),
    // 4 GRASS: touceira de capim
    C(...ring(9, (a, i) => [blade(0.06, 0.7 + 0.35 * ((i * 5) % 9) / 9, a, 0.15 + 0.35 * ((i * 4) % 9) / 9), [0.4, 0.46, 0.17]])),
    // 5 AGAVE: agave / babosa / iúca, roseta de folhas pontudas
    C(...ring(10, (a, i) => [blade(0.13, 0.95 + 0.25 * (i % 3) / 2, a, 0.35 + 0.6 * ((i * 3) % 10) / 10, 0.05), [0.24, 0.36, 0.3]])),
    // 6 CACTUS: mandacaru / saguaro, coluna com braços
    C([cyl(0.22, 0.26, 2.2, 7, 0, 0, 0), [0.11, 0.27, 0.12]], [ico(0.22, 0, 2.2, 0, 1, 0.6, 1), [0.13, 0.3, 0.13]],
      [cyl(0.12, 0.12, 0.55, 6, 0.2, 0.95, 0, -Math.PI / 2), [0.11, 0.27, 0.12]], [cyl(0.12, 0.13, 0.8, 6, 0.7, 0.9, 0), [0.11, 0.27, 0.12]],
      [cyl(0.11, 0.11, 0.45, 6, -0.2, 1.35, 0, Math.PI / 2), [0.11, 0.27, 0.12]], [cyl(0.11, 0.12, 0.6, 6, -0.6, 1.3, 0), [0.11, 0.27, 0.12]]),
    // 7 BANANA: bananeira / helicônia, folhas grandes
    C([cyl(0.1, 0.15, 1.5, 6, 0, 0, 0), [0.2, 0.3, 0.12]], ...ring(6, (a, i) => [leaf(1.4, 0.5, a, -0.75 + 0.8 * ((i * 5) % 6) / 6, 1.4), [0.2, 0.46, 0.1]])),
    // 8 HEATH: lavanda / alecrim / urze, almofada baixa cinza-esverdeada com pontas roxas
    C([ico(0.62, 0, 0.3, 0, 1, 0.5, 1), [0.27, 0.33, 0.23]], ...dots(5, 0.1, 0.52, 0.35, [0.42, 0.3, 0.62])),
    // 9 PALMETTO: palmeira-anã / palmito jovem
    C([cyl(0.12, 0.16, 0.6, 5, 0, 0, 0), BARK_P], ...ring(9, (a, i) => [leaf(1.05, 0.38, a, -0.5 + 0.85 * ((i * 4) % 9) / 9, 0.6), PALM])),
    // 10 BOXWOOD: buxinho / topiaria arredondada
    C([ico(0.6, 0, 0.6, 0, 1, 1, 1, 1), [0.11, 0.27, 0.08]]),
  ];
}
