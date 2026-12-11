// Leitor de tiles vetoriais (Mapbox Vector Tile, esquema OpenMapTiles do OpenFreeMap) e geometria básica
// sobre as feições decodificadas. Usado pelos workers que montam os blocos do mundo.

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

/** TileJSON do OpenFreeMap (esquema OpenMapTiles): o motor e o download de região leem o mesmo. */
export const TILEJSON = 'https://tiles.openfreemap.org/planet';
