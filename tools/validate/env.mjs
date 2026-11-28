// Ambiente do validador: faz o Node parecer o worker do navegador para o motor (src/engine) rodar SEM mudanças.
//  - fetch com cache em disco (.cache/validate): a segunda execução não toca a rede;
//  - createImageBitmap + OffscreenCanvas mínimos: só o que ground.js usa para ler o PNG do relevo.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CACHE = path.join(ROOT, '.cache', 'validate');
fs.mkdirSync(CACHE, { recursive: true });

export const net = { requests: 0, hits: 0, offline: false };
const realFetch = globalThis.fetch;
const MAX_PAR = 8;
let running = 0;
const queue = [];
const slot = () => new Promise((ok) => { if (running < MAX_PAR) { running++; ok(); } else queue.push(ok); });
const release = () => { const nx = queue.shift(); if (nx) nx(); else running--; };

async function download(url) {
  await slot();
  try {
    let last;
    for (let i = 0; i < 4; i++) {
      try {
        const res = await realFetch(url, { signal: AbortSignal.timeout(30000) });
        if (res.status === 404 || res.status === 204) return { status: 404, body: Buffer.alloc(0) };
        if (res.status >= 500 || res.status === 429) throw new Error(`HTTP ${res.status}`);
        if (!res.ok) return { status: res.status, body: Buffer.alloc(0) };
        return { status: 200, body: Buffer.from(await res.arrayBuffer()) };
      } catch (e) { last = e; await new Promise((r) => setTimeout(r, 400 * 2 ** i)); }
    }
    throw new Error(`falha ao baixar ${url}: ${last?.message || last}`);
  } finally { release(); }
}

const pending = new Map();
globalThis.fetch = (url) => {
  url = String(url);
  let p = pending.get(url);
  if (p) return p.then((r) => new Response(r.status === 200 ? r.body : null, { status: r.status }));
  const file = path.join(CACHE, crypto.createHash('sha1').update(url).digest('hex'));
  // o TileJSON aponta para a versão atual do planeta: vale por um dia; os tiles (URL com a versão) valem sempre
  const ttl = /\/planet$/.test(url) ? 864e5 : Infinity;
  p = (async () => {
    let st = null;
    try { st = fs.statSync(file); } catch { /* sem cache */ }
    if (st && (net.offline || Date.now() - st.mtimeMs < ttl)) { net.hits++; return { status: st.size ? 200 : 404, body: fs.readFileSync(file) }; }
    if (net.offline) throw new Error(`sem cache para ${url} (modo --offline)`);
    net.requests++;
    let r;
    try { r = await download(url); } catch (e) { if (st) return { status: st.size ? 200 : 404, body: fs.readFileSync(file) }; throw e; }
    if (r.status === 200 || r.status === 404) fs.writeFileSync(file, r.body);
    return r;
  })();
  pending.set(url, p);
  p.then(() => pending.delete(url), () => pending.delete(url));
  return p.then((r) => new Response(r.status === 200 ? r.body : null, { status: r.status }));
};

// ---------- PNG (8 bits, sem entrelaçamento: é o que o Terrarium serve) -> RGBA
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('relevo: não é PNG');
  let pos = 8, w = 0, h = 0, depth = 0, ct = 0, lace = 0, pal = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8), d = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; ct = d[9]; lace = d[12]; }
    else if (type === 'PLTE') pal = d;
    else if (type === 'IDAT') idat.push(d);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (depth !== 8 || lace) throw new Error(`relevo: PNG não suportado (${depth} bits, entrelaçado ${lace})`);
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct], bpl = w * ch, raw = zlib.inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(h * bpl);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (bpl + 1)], src = y * (bpl + 1) + 1, dst = y * bpl;
    for (let i = 0; i < bpl; i++) {
      const a = i >= ch ? px[dst + i - ch] : 0, b = y ? px[dst + i - bpl] : 0, c = y && i >= ch ? px[dst + i - bpl - ch] : 0;
      let v = raw[src + i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[dst + i] = v;
    }
  }
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const s = i * ch, o = i * 4;
    if (ct === 2 || ct === 6) { out[o] = px[s]; out[o + 1] = px[s + 1]; out[o + 2] = px[s + 2]; }
    else if (ct === 3) { out[o] = pal[px[s] * 3]; out[o + 1] = pal[px[s] * 3 + 1]; out[o + 2] = pal[px[s] * 3 + 2]; }
    else out[o] = out[o + 1] = out[o + 2] = px[s];
    out[o + 3] = 255;
  }
  return { width: w, height: h, data: out };
}

globalThis.createImageBitmap = async (blob) => decodePng(Buffer.from(await blob.arrayBuffer()));
globalThis.OffscreenCanvas = class {
  constructor(w, h) { this.width = w; this.height = h; }
  getContext() {
    let img = null;
    return {
      drawImage: (bmp) => { img = bmp; },
      getImageData: () => { if (!img) throw new Error('OffscreenCanvas do validador: só drawImage + getImageData'); return img; },
    };
  }
};
