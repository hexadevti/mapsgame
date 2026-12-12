// Blocos montados em disco: um bloco já montado volta do disco em vez de ser montado de novo — sem baixar nem
// decodificar tiles e sem montar o modelo de ruas (que é o que mais ocupa memória nos workers).
//
// Um arquivo por bloco na pasta privada do site (OPFS), escrito pelo próprio worker:
//   uint32 (tamanho do cabeçalho) | cabeçalho JSON | arrays, cada um alinhado em 8 bytes
// Na leitura as malhas vêm num ArrayBuffer só e os arrays são vistas dele.
//
// Nome: versão do código + hash de z/x/y, tamanho e opções. A versão é o hash do texto dos módulos do worker:
// mudou o código, os blocos antigos deixam de valer (e são apagados). Um bloco montado com dado faltando (rede
// falhou e caiu no reserva) não é guardado.
const DIR = 'mg-chunks', MAX = 1500;

/** contador de quedas no reserva (rede falhou); `softFail(v)` vai num .catch e devolve `v` */
export const soft = { n: 0 };
export const softFail = (v) => () => { soft.n++; return v; };

const fnv = (t, h = 0x811c9dc5) => { for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193); return h >>> 0; };

// hash do texto do módulo de entrada e de tudo o que ele importa daqui (./ e ../)
let verP = null;
const version = (entry) => (verP ??= (async () => {
  const seen = new Map(), todo = [entry];
  while (todo.length) {
    const u = todo.pop();
    if (seen.has(u)) continue;
    const r = await fetch(u, { cache: 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const t = await r.text(); seen.set(u, t);
    for (const m of t.matchAll(/from\s+'(\.{1,2}\/[^']+)'/g)) todo.push(new URL(m[1], u).href);
  }
  let h = 0x811c9dc5;
  for (const u of [...seen.keys()].sort()) h = fnv(seen.get(u), h);
  return h.toString(36);
})().catch(() => { verP = null; return null; }));

let dirP = null;
const dir = (ver) => (dirP ??= (async () => {
  const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIR, { create: true });
  prune(d, ver); // em segundo plano
  return d;
})().catch((e) => { dirP = null; throw e; }));

// saem os blocos de outra versão do código e, passando do limite, os que sobrarem primeiro
async function prune(d, ver) {
  try {
    if (Math.random() > 0.25) return; // um worker em cada quatro basta
    const keep = [];
    for await (const name of d.keys()) { if (name.startsWith(ver + '-')) keep.push(name); else await d.removeEntry(name).catch(() => {}); }
    for (let i = 0; i < keep.length - MAX; i++) await d.removeEntry(keep[i]).catch(() => {});
  } catch { /* sem disco */ }
}

/** chave do bloco { ver, name, id }, ou null se não der para usar o disco */
export async function chunkKey(entry, { z, x, y, S, opts }) {
  if (!globalThis.navigator?.storage?.getDirectory) return null;
  const ver = await version(entry);
  if (!ver) return null;
  const id = `${z}/${x}/${y}|${S.toFixed(2)}|${JSON.stringify(opts || {})}`;
  return { ver, id, name: `${ver}-${z}-${x}-${y}-${fnv(id).toString(36)}` };
}

const TYPES = { Float32Array, Float64Array, Uint8Array, Uint8ClampedArray, Uint16Array, Uint32Array, Int8Array, Int16Array, Int32Array };

/** lê do disco: { result, transfer } pronto para postMessage, ou null */
export async function loadChunk(key) {
  try {
    const d = await dir(key.ver);
    const buf = await (await (await d.getFileHandle(key.name)).getFile()).arrayBuffer();
    const hl = new Uint32Array(buf, 0, 1)[0], head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl)));
    if (head.id !== key.id) return null;
    const t = head.tex, geo = buf.slice(0, t.o); // a textura (por último no arquivo) não fica presa junto das malhas
    const un = (o) => {
      if (!o || typeof o !== 'object') return o;
      if (Array.isArray(o)) return o.map(un);
      if (o.$t) return new TYPES[o.$t](geo, o.o, o.n);
      const r = {}; for (const k in o) r[k] = un(o[k]); return r;
    };
    const result = un(head.res);
    result.tex = await createImageBitmap(new ImageData(new Uint8ClampedArray(buf, t.o, t.w * t.h * 4), t.w, t.h));
    return { result, transfer: [geo, result.tex] };
  } catch { return null; } // não existe (ou não deu para ler): monta
}

/** guarda (chamar ANTES de transferir os buffers); `tex` = ImageData da textura do chão */
export async function saveChunk(key, result, tex) {
  let fh = null;
  try {
    const parts = []; let at = 0; // [offset, Uint8Array]
    const put = (a) => { const o = at; parts.push([o, new Uint8Array(a.buffer, a.byteOffset, a.byteLength)]); at = (o + a.byteLength + 7) & ~7; return o; };
    const en = (o) => {
      if (!o || typeof o !== 'object') return o;
      if (ArrayBuffer.isView(o)) { const $t = o.constructor.name; if (!TYPES[$t]) throw new Error('tipo ' + $t); return { $t, o: put(o), n: o.length }; }
      if (Array.isArray(o)) return o.map(en);
      if (Object.getPrototypeOf(o) !== Object.prototype) throw new Error('objeto não guardável');
      const r = {}; for (const k in o) if (k !== 'tex') r[k] = en(o[k]); return r;
    };
    const head = { id: key.id, res: en(result), tex: { w: tex.width, h: tex.height, o: put(tex.data) } };
    // o cabeçalho vem antes dos arrays: os offsets dele somam o próprio tamanho (em duas passadas)
    const enc = new TextEncoder(), size = (h) => (4 + enc.encode(JSON.stringify(h)).length + 7) & ~7;
    const shift = (o, by) => { if (o && typeof o === 'object') { if (typeof o.o === 'number' && (o.$t || o.w)) o.o += by; else for (const k in o) shift(o[k], by); } };
    const base = size(head) + 64; // folga: os offsets crescem alguns dígitos
    shift(head.res, base); shift(head.tex, base);
    const hb = enc.encode(JSON.stringify(head));
    if (4 + hb.length > base) throw new Error('cabeçalho');
    const d = await dir(key.ver);
    fh = await (await d.getFileHandle(key.name, { create: true })).createSyncAccessHandle();
    fh.truncate(0);
    fh.write(new Uint32Array([hb.length]), { at: 0 }); fh.write(hb, { at: 4 });
    for (const [o, u8] of parts) fh.write(u8, { at: base + o });
    fh.flush();
  } catch { /* sem disco, ou outro worker escrevendo o mesmo bloco: segue só na memória */ } finally { try { fh?.close(); } catch { /* */ } }
}

/** apaga todos os blocos montados (botão "Limpar" da cache) */
export const clearChunks = async () => { try { await (await navigator.storage.getDirectory()).removeEntry(DIR, { recursive: true }); } catch { /* não havia */ } };
