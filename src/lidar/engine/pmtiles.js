// Leitor mínimo de PMTiles v3 (https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md).
//
// Um .pmtiles é um arquivo único com a pirâmide inteira de tiles; lê-se só o pedaço necessário com pedidos
// HTTP de faixa (Range). Estrutura:
//  - cabeçalho fixo de 127 bytes: onde ficam o diretório raiz, os diretórios-folha e os dados; compressão; zooms;
//  - cada tile tem um número: os tiles de todos os zooms anteriores + a posição na curva de Hilbert do seu zoom;
//  - um diretório é uma lista ordenada por esse número, em colunas de varints (ids em delta, repetições,
//    tamanhos, posições). Entrada com repetição 0 aponta para um diretório-folha; senão, para o dado do tile.
// Um tile custa até dois pedidos: o diretório-folha (guardado; serve à vizinhança toda) e o tile.

const HEAD = 16384; // o primeiro pedido traz cabeçalho + diretório raiz (a especificação garante que cabem)

async function gunzip(buf) {
  return new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

function tileId(z, x, y) {
  let acc = 0;
  for (let i = 0; i < z; i++) acc += 4 ** i;
  let d = 0;
  for (let s = 2 ** z / 2; s >= 1; s /= 2) {
    const rx = (x & s) > 0 ? 1 : 0, ry = (y & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) { if (rx === 1) { x = s - 1 - x; y = s - 1 - y; } const t = x; x = y; y = t; }
  }
  return acc + d;
}

function readDir(buf) {
  let p = 0;
  const varint = () => { let v = 0, mul = 1, b; do { b = buf[p++]; v += (b & 127) * mul; mul *= 128; } while (b & 128); return v; };
  const n = varint(), ids = new Float64Array(n), runs = new Uint32Array(n), lens = new Uint32Array(n), offs = new Float64Array(n);
  let id = 0;
  for (let i = 0; i < n; i++) ids[i] = id += varint();
  for (let i = 0; i < n; i++) runs[i] = varint();
  for (let i = 0; i < n; i++) lens[i] = varint();
  for (let i = 0; i < n; i++) { const v = varint(); offs[i] = v === 0 && i > 0 ? offs[i - 1] + lens[i - 1] : v - 1; }
  return { ids, runs, lens, offs };
}

function find(dir, id) { // última entrada com número <= id
  let lo = 0, hi = dir.ids.length - 1, at = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (dir.ids[mid] <= id) { at = mid; lo = mid + 1; } else hi = mid - 1; }
  return at;
}

export class PMTiles {
  constructor(url) { this.url = url; this.headP = null; this.leaves = new Map(); }

  async range(off, len) {
    const res = await fetch(this.url, { headers: { Range: `bytes=${off}-${off + len - 1}` } });
    if (res.status !== 206) { res.body?.cancel(); throw new Error(`pmtiles HTTP ${res.status}`); } // 200 seria o arquivo inteiro
    return new Uint8Array(await res.arrayBuffer());
  }

  header() {
    this.headP ??= (async () => {
      const b = await this.range(0, HEAD), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
      if (String.fromCharCode(...b.subarray(0, 7)) !== 'PMTiles' || b[7] !== 3) throw new Error('não é PMTiles v3');
      const u64 = (o) => Number(v.getBigUint64(o, true));
      const h = { rootOff: u64(8), rootLen: u64(16), leafOff: u64(40), dataOff: u64(56), dirGzip: b[97] === 2, tileGzip: b[98] === 2, minZoom: b[100], maxZoom: b[101] };
      if ((b[97] !== 1 && b[97] !== 2) || (b[98] !== 1 && b[98] !== 2)) throw new Error('pmtiles: compressão não suportada');
      const raw = b.subarray(h.rootOff, h.rootOff + h.rootLen);
      h.root = readDir(h.dirGzip ? await gunzip(raw) : raw);
      return h;
    })();
    this.headP.catch(() => { this.headP = null; });
    return this.headP;
  }

  leaf(h, off, len) {
    let p = this.leaves.get(off);
    if (p) { this.leaves.delete(off); this.leaves.set(off, p); return p; }
    p = this.range(h.leafOff + off, len).then((raw) => (h.dirGzip ? gunzip(raw) : raw)).then(readDir);
    p.catch(() => this.leaves.delete(off));
    this.leaves.set(off, p);
    while (this.leaves.size > 16) this.leaves.delete(this.leaves.keys().next().value);
    return p;
  }

  /** Bytes do tile (já descomprimidos), ou null se o arquivo não tem esse tile. */
  async tile(z, x, y) {
    const h = await this.header();
    if (z < h.minZoom || z > h.maxZoom) return null;
    const id = tileId(z, x, y);
    let dir = h.root;
    for (let depth = 0; depth < 4; depth++) {
      const i = find(dir, id);
      if (i < 0) return null;
      if (dir.runs[i] === 0) { dir = await this.leaf(h, dir.offs[i], dir.lens[i]); continue; }
      if (id >= dir.ids[i] + dir.runs[i]) return null;
      const raw = await this.range(h.dataOff + dir.offs[i], dir.lens[i]);
      return h.tileGzip ? gunzip(raw) : raw;
    }
    return null;
  }
}
