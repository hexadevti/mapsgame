// Ruas, prédios e áreas verdes a partir dos tiles vetoriais do mapa (OpenFreeMap, esquema OpenMapTiles).
// Os tiles vêm de uma CDN (normalmente já estão no cache do navegador, o mapa baixou os mesmos) e
// chegam em < 1 s, enquanto o Overpass pode levar minutos. Servem para montar a cena na hora; o
// Overpass, mais completo (faixas, larguras, telhados, árvores, postes), refina depois.
// A saída imita a resposta do Overpass ({ elements: [...] }), para o resto do código não mudar.

const Z = 14; // nível máximo dos tiles (o de mais detalhe)
const TILEJSON = 'https://tiles.openfreemap.org/planet';
const DEG = Math.PI / 180;

// ---------- leitor de protobuf (o mínimo do formato Mapbox Vector Tile)
class Reader {
  constructor(buf, pos = 0, end = buf.length) { this.buf = buf; this.pos = pos; this.end = end; }
  varint() {
    let v = 0, mul = 1, b;
    do { b = this.buf[this.pos++]; v += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80);
    return v;
  }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.pos += this.varint();
    else if (wire === 5) this.pos += 4;
    else throw new Error(`protobuf: tipo ${wire}`);
  }
  sub() { const n = this.varint(); const r = new Reader(this.buf, this.pos, this.pos + n); this.pos += n; return r; }
  string() { const r = this.sub(); return new TextDecoder().decode(this.buf.subarray(r.pos, r.end)); }
  packed() { const r = this.sub(), out = []; while (r.pos < r.end) out.push(r.varint()); return out; }
}

function readValue(r) {
  let v = null;
  const dv = new DataView(r.buf.buffer, r.buf.byteOffset);
  while (r.pos < r.end) {
    const key = r.varint(), f = key >> 3;
    if (f === 1) v = r.string();
    else if (f === 2) { v = dv.getFloat32(r.pos, true); r.pos += 4; }
    else if (f === 3) { v = dv.getFloat64(r.pos, true); r.pos += 8; }
    else if (f === 4 || f === 5) v = r.varint();
    else if (f === 6) { const n = r.varint(); v = n % 2 ? -(n + 1) / 2 : n / 2; }
    else if (f === 7) v = !!r.varint();
    else r.skip(key & 7);
  }
  return v;
}

/** Decodifica um tile: { camada: { extent, features: [{ type, props, geom: [[[x,y],...], ...] }] } } */
export function decodeTile(buf, wanted) {
  const r = new Reader(buf), layers = {};
  while (r.pos < r.end) {
    const key = r.varint();
    if (key >> 3 !== 3) { r.skip(key & 7); continue; }
    const lr = r.sub();
    let name = '', extent = 4096;
    const keys = [], values = [], raw = [];
    while (lr.pos < lr.end) {
      const k = lr.varint(), f = k >> 3;
      if (f === 1) name = lr.string();
      else if (f === 2) raw.push(lr.sub());
      else if (f === 3) keys.push(lr.string());
      else if (f === 4) values.push(readValue(lr.sub()));
      else if (f === 5) extent = lr.varint();
      else lr.skip(k & 7);
    }
    if (wanted && !wanted.has(name)) continue;
    const features = raw.map((fr) => {
      let type = 0, tags = [], geom = [];
      while (fr.pos < fr.end) {
        const k = fr.varint(), f = k >> 3;
        if (f === 2) tags = fr.packed();
        else if (f === 3) type = fr.varint();
        else if (f === 4) geom = fr.packed();
        else fr.skip(k & 7);
      }
      const props = {};
      for (let i = 0; i + 1 < tags.length; i += 2) props[keys[tags[i]]] = values[tags[i + 1]];
      return { type, props, geom: decodeGeom(geom) };
    });
    layers[name] = { extent, features };
  }
  return layers;
}

function decodeGeom(cmds) {
  const lines = [];
  let x = 0, y = 0, line = null;
  const zz = (n) => (n >>> 1) ^ -(n & 1);
  for (let i = 0; i < cmds.length;) {
    const c = cmds[i++], id = c & 7, count = c >> 3;
    if (id === 7) { if (line?.length) line.push([line[0][0], line[0][1]]); continue; }
    for (let k = 0; k < count; k++) {
      x += zz(cmds[i++]); y += zz(cmds[i++]);
      if (id === 1) { line = [[x, y]]; lines.push(line); } else line.push([x, y]);
    }
  }
  return lines;
}

// ---------- geometria
const ringArea = (r) => { let a = 0; for (let i = 1; i < r.length; i++) a += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1]; return a / 2; };

/** Recorta uma linha ao quadrado [0,E]²: devolve os pedaços, com os pontos de corte na borda. */
export function clipLine(pts, E) {
  const out = [];
  let cur = null;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    let t0 = 0, t1 = 1;
    const dx = x1 - x0, dy = y1 - y0;
    let ok = true;
    for (const [p, q] of [[-dx, x0], [dx, E - x0], [-dy, y0], [dy, E - y0]]) {
      if (p === 0) { if (q < 0) { ok = false; break; } continue; }
      const t = q / p;
      if (p < 0) { if (t > t1) { ok = false; break; } if (t > t0) t0 = t; } else { if (t < t0) { ok = false; break; } if (t < t1) t1 = t; }
    }
    if (!ok || t1 - t0 < 1e-9) { cur = null; continue; }
    const a = t0 === 0 ? [x0, y0] : [x0 + dx * t0, y0 + dy * t0];
    const b = t1 === 1 ? [x1, y1] : [x0 + dx * t1, y0 + dy * t1];
    if (!cur || t0 > 0) { cur = [a]; out.push(cur); }
    cur.push(b);
    if (t1 < 1) cur = null;
  }
  return out.filter((l) => l.length > 1);
}

/** Recorta um anel ao quadrado [0,E]² (Sutherland–Hodgman). */
export function clipRing(ring, E) {
  let pts = ring.slice(0, -1);
  for (const [axis, lim, keepLess] of [[0, 0, false], [0, E, true], [1, 0, false], [1, E, true]]) {
    const inside = (p) => (keepLess ? p[axis] <= lim : p[axis] >= lim);
    const next = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length], b = pts[i];
      const ia = inside(a), ib = inside(b);
      if (ia !== ib) {
        const t = (lim - a[axis]) / (b[axis] - a[axis]);
        next.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
      if (ib) next.push(b);
    }
    pts = next;
    if (pts.length < 3) return null;
  }
  pts.push([pts[0][0], pts[0][1]]);
  return pts;
}

/** Agrupa os anéis de um polígono MVT: [{ outer, holes }]. Externos têm área positiva. */
export function polygons(rings) {
  const out = [];
  for (const r of rings) {
    if (r.length < 4) continue;
    const a = ringArea(r);
    if (a > 0) out.push({ outer: r, holes: [] });
    else if (a < 0 && out.length) out[out.length - 1].holes.push(r);
  }
  return out;
}

// ---------- conversão para o formato do Overpass
const ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);

function roadTags(p) {
  const c = p.class;
  let hw = null;
  if (ROAD_CLASSES.has(c)) hw = p.ramp ? `${c}_link` : c;
  else if (c === 'minor') hw = 'residential';
  else if (c === 'service') hw = 'service';
  else if (c === 'track') hw = 'track';
  else if (c === 'busway') hw = 'service';
  // caminhos: só os calçadões (o tile não diz quais são calçadas ao lado da rua, que o jogo já desenha)
  else if (c === 'path' && p.subclass === 'pedestrian') hw = 'pedestrian';
  if (!hw) return null;
  const t = { highway: hw };
  if (p.service) t.service = p.service;
  if (p.oneway === 1) t.oneway = 'yes';
  else if (p.oneway === -1) t.oneway = '-1';
  if (p.brunnel === 'bridge') t.bridge = 'yes';
  else if (p.brunnel === 'tunnel') t.tunnel = 'yes';
  if (p.layer) t.layer = String(p.layer);
  if (p.name) t.name = p.name;
  if (p.surface === 'unpaved') t.surface = 'unpaved';
  return t;
}

function greenTags(layer, p) {
  const c = p.class;
  if (layer === 'water') {
    if (p.brunnel === 'tunnel' || p.intermittent === 1) return null;
    return { natural: 'water' };
  }
  if (layer === 'park') return c === 'park' ? { leisure: 'park' } : null;
  if (layer === 'landcover') {
    if (c === 'wood') return { natural: 'wood' };
    if (c === 'grass') return p.subclass === 'park' || p.subclass === 'garden' ? { leisure: p.subclass } : { landuse: 'grass' };
    if (c === 'farmland') return { landuse: 'meadow' };
    if (c === 'wetland') return { natural: 'grassland' };
    return null;
  }
  if (layer === 'landuse') {
    if (c === 'cemetery') return { landuse: 'cemetery' };
    if (c === 'pitch') return { leisure: 'pitch' };
    if (c === 'playground') return { leisure: 'playground' };
    return null;
  }
  return null;
}

const LAYERS = new Set(['transportation', 'building', 'water', 'waterway', 'park', 'landcover', 'landuse']);

let templatePromise = null;
function tileTemplate(given) {
  if (given) return Promise.resolve(given);
  templatePromise ??= fetch(TILEJSON).then((r) => r.json()).then((j) => j.tiles[0])
    .catch((e) => { templatePromise = null; throw e; });
  return templatePromise;
}

/**
 * Baixa os tiles em volta do ponto e devolve { osm, osmB, osmG } no formato do Overpass.
 * @param template URL dos tiles ({z}/{x}/{y}), a mesma que o mapa usa (opcional)
 */
export async function fetchTileArea(lng, lat, radius, template = null, { margin = 300 } = {}) {
  const t0 = performance.now();
  const url = await tileTemplate(template);
  const n = 2 ** Z;
  const toTile = (lo, la) => {
    const s = Math.sin(la * DEG);
    return [((lo + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
  };
  const R = radius + margin;
  const dLat = R / 111320, dLng = R / (111320 * Math.cos(lat * DEG));
  const [ax, ay] = toTile(lng - dLng, lat + dLat), [bx, by] = toTile(lng + dLng, lat - dLat);
  const jobs = [];
  for (let tx = Math.floor(ax); tx <= Math.floor(bx); tx++) {
    for (let ty = Math.floor(ay); ty <= Math.floor(by); ty++) {
      const u = url.replace('{z}', Z).replace('{x}', tx).replace('{y}', ty);
      jobs.push(fetch(u, { signal: AbortSignal.timeout(20000) })
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
        .then((b) => ({ tx, ty, layers: decodeTile(new Uint8Array(b), LAYERS) })));
    }
  }
  const tiles = await Promise.all(jobs);
  const t1 = performance.now();

  // coordenadas globais (unidades de tile * extent) -> lat/lng
  const toLL = (gx, gy, E) => {
    const x = gx / (E * n), y = gy / (E * n);
    return { lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / DEG, lon: x * 360 - 180 };
  };
  const mPerUnit = (E) => (40075016.7 * Math.cos(lat * DEG)) / (n * E);
  const [cgx, cgy] = toTile(lng, lat);
  // só o que chega a menos de R do centro (os tiles cobrem bem mais que a área)
  const near = (pts, ox, oy, E) => {
    const lim = R / mPerUnit(E), cx = cgx * E - ox, cy = cgy * E - oy;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return x1 > cx - lim && x0 < cx + lim && y1 > cy - lim && y0 < cy + lim;
  };

  // nós: vértices iguais (mesma coordenada inteira) = mesmo nó, inclusive entre tiles vizinhos; os
  // pontos de corte na borda do tile casam com os do vizinho com tolerância de ~2 unidades (o gerador
  // dos tiles arredonda os pontos que ficam fora da margem)
  const nodeIds = new Map();
  let nextNode = 1;
  const nodeId = (gx, gy, E, onEdge) => {
    if (!onEdge) {
      const k = `${Math.round(gx)},${Math.round(gy)}`;
      return nodeIds.get(k) ?? (nodeIds.set(k, nextNode), nextNode++);
    }
    const vertical = Math.abs(gx / E - Math.round(gx / E)) < 1e-6; // borda x = constante
    const fixed = Math.round(vertical ? gx : gy), along = vertical ? gy : gx;
    for (let d = -2; d <= 2; d++) {
      const id = nodeIds.get(`e${vertical ? 'v' : 'h'}${fixed},${Math.round(along) + d}`);
      if (id) return id;
    }
    const id = nextNode++;
    nodeIds.set(`e${vertical ? 'v' : 'h'}${fixed},${Math.round(along)}`, id);
    return id;
  };

  const roads = [], buildings = [], green = [];
  let wayId = 1;
  const relGeom = (polys, ox, oy, E) => polys.flatMap((p) => [p.outer, ...p.holes].map((r, i) => ({
    type: 'way', role: i === 0 ? 'outer' : 'inner', geometry: r.map(([x, y]) => toLL(ox + x, oy + y, E)),
  })));
  const areaEl = (polys, tags, ox, oy, E) => {
    if (polys.length === 1 && !polys[0].holes.length) {
      return { type: 'way', id: wayId++, tags, geometry: polys[0].outer.map(([x, y]) => toLL(ox + x, oy + y, E)) };
    }
    return { type: 'relation', id: wayId++, tags, members: relGeom(polys, ox, oy, E) };
  };

  for (const { tx, ty, layers } of tiles) {
    for (const [name, layer] of Object.entries(layers)) {
      const E = layer.extent, ox = tx * E, oy = ty * E;
      for (const f of layer.features) {
        const p = f.props;
        if (name === 'transportation') {
          if (f.type !== 2) continue;
          const tags = roadTags(p);
          if (!tags) continue;
          for (const src of f.geom) {
            for (const piece of clipLine(src, E)) {
              if (!near(piece, ox, oy, E)) continue;
              const edge = (q) => q[0] === 0 || q[0] === E || q[1] === 0 || q[1] === E;
              roads.push({
                type: 'way', id: wayId++, tags,
                nodes: piece.map((q) => nodeId(ox + q[0], oy + q[1], E, edge(q))),
                geometry: piece.map((q) => toLL(ox + q[0], oy + q[1], E)),
              });
            }
          }
        } else if (name === 'building') {
          if (f.type !== 3 || p.hide_3d) continue;
          const h = Number(p.render_height) || 0, mh = Number(p.render_min_height) || 0;
          if (h <= mh) continue;
          const tags = { building: 'yes', height: String(h) };
          if (mh) tags.min_height = String(mh);
          if (p.colour) tags['building:colour'] = p.colour;
          const m = mPerUnit(E);
          // o tile junta os prédios de mesma altura num polígono só: cada parte vira um prédio
          for (const poly of polygons(f.geom)) {
            // cada prédio fica no tile que tem o centro dele (os vizinhos trazem cópias na margem)
            const o = poly.outer;
            let cx = 0, cy = 0;
            for (let i = 1; i < o.length; i++) { cx += o[i][0]; cy += o[i][1]; }
            cx /= o.length - 1; cy /= o.length - 1;
            if (cx < 0 || cy < 0 || cx >= E || cy >= E) continue;
            if (Math.hypot((ox + cx) / E - cgx, (oy + cy) / E - cgy) * E * m > radius) continue;
            const el = areaEl([poly], { ...tags }, ox, oy, E);
            el.id = (Math.round(ox + cx) * 7919 + Math.round(oy + cy) * 104729) % 1e9; // estável entre cargas
            buildings.push(el);
          }
        } else if (name === 'waterway') {
          if (f.type !== 2 || (p.class !== 'river' && p.class !== 'canal') || p.brunnel === 'tunnel') continue;
          for (const src of f.geom) {
            for (const piece of clipLine(src, E)) {
              if (near(piece, ox, oy, E)) green.push({ type: 'way', id: wayId++, tags: { waterway: p.class }, geometry: piece.map((q) => toLL(ox + q[0], oy + q[1], E)) });
            }
          }
        } else {
          if (f.type !== 3) continue;
          const tags = greenTags(name, p);
          if (!tags) continue;
          const polys = [];
          for (const poly of polygons(f.geom)) {
            const outer = clipRing(poly.outer, E);
            if (!outer || !near(outer, ox, oy, E)) continue;
            polys.push({ outer, holes: poly.holes.map((h) => clipRing(h, E)).filter(Boolean) });
          }
          if (polys.length) green.push(areaEl(polys, tags, ox, oy, E));
        }
      }
    }
  }
  console.info(`[tiles] ${tiles.length} tiles em ${Math.round(t1 - t0)} ms, conversão ${Math.round(performance.now() - t1)} ms:`
    + ` ${roads.length} ruas, ${buildings.length} prédios, ${green.length} áreas`);
  return { osm: { elements: roads, fromTiles: true }, osmB: { elements: buildings, fromTiles: true }, osmG: { elements: green, fromTiles: true } };
}
