// Worker clássico: baixa um nó EPT (.laz), descomprime com laz-perf (WASM) e devolve
// posições locais + cores (RGB da ortofoto e por classe LAS). Sem pós-processamento.
const LAZPERF = 'https://unpkg.com/laz-perf@0.0.7/lib/worker/';
importScripts(LAZPERF + 'laz-perf.js');
const ready = createLazPerf({ locateFile: (f) => LAZPERF + f });

// cores ASPRS por classe (LAS 1.2)
const CLASS_RGB = {
  1: [170, 170, 170], // não classificado
  2: [166, 124, 82],  // solo
  3: [140, 200, 90],  // vegetação baixa
  4: [80, 170, 60],   // vegetação média
  5: [30, 120, 40],   // vegetação alta
  6: [230, 90, 70],   // edificação
  7: [255, 0, 255],   // ruído
  9: [60, 130, 230],  // água
  17: [250, 200, 60], // ponte
};

self.onmessage = async (e) => {
  const { id, url, origin, mode } = e.data;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    const M = await ready;
    const hv = new DataView(buf.buffer);
    const sx = hv.getFloat64(131, true), sy = hv.getFloat64(139, true), sz = hv.getFloat64(147, true);
    const ox = hv.getFloat64(155, true), oy = hv.getFloat64(163, true), oz = hv.getFloat64(171, true);

    const filePtr = M._malloc(buf.length);
    M.HEAPU8.set(buf, filePtr);
    const laz = new M.LASZip();
    laz.open(filePtr, buf.length);
    const n = laz.getCount(), len = laz.getPointLength(), fmt = laz.getPointFormat() & 0x3f;
    const ptPtr = M._malloc(len);
    // deslocamentos por formato de ponto LAS
    const ext = fmt >= 6;
    const clsOff = ext ? 16 : 15;
    const rgbOff = { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 }[fmt];

    if (mode === 'raw') {
      // [leste, norte, altitude, classe] relativos à origem (diagnóstico)
      const out = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        laz.getPoint(ptPtr);
        const v = new DataView(M.HEAPU8.buffer, ptPtr, len);
        out[i * 4] = v.getInt32(0, true) * sx + ox - origin[0];
        out[i * 4 + 1] = v.getInt32(4, true) * sy + oy - origin[1];
        out[i * 4 + 2] = v.getInt32(8, true) * sz + oz;
        out[i * 4 + 3] = ext ? v.getUint8(clsOff) : v.getUint8(clsOff) & 31;
      }
      laz.delete(); M._free(ptPtr); M._free(filePtr);
      self.postMessage({ id, n, pts: out }, [out.buffer]);
      return;
    }
    if (mode === 'hist') {
      // histograma de classes LAS do nó (diagnóstico)
      // altura acima do solo: mínimo do solo (classe 2) numa célula de 10 m
      const P = [];
      const gmin = new Map(), cell = (E, N) => `${Math.floor(E / 10)},${Math.floor(N / 10)}`;
      for (let i = 0; i < n; i++) {
        laz.getPoint(ptPtr);
        const v = new DataView(M.HEAPU8.buffer, ptPtr, len);
        const c = ext ? v.getUint8(clsOff) : v.getUint8(clsOff) & 31;
        const E = v.getInt32(0, true) * sx + ox, N = v.getInt32(4, true) * sy + oy, Z = v.getInt32(8, true) * sz + oz;
        P.push([c, E, N, Z]);
        if (c === 2) { const k = cell(E, N), g = gmin.get(k); if (g === undefined || Z < g) gmin.set(k, Z); }
      }
      laz.delete(); M._free(ptPtr); M._free(filePtr);
      const by = {};
      for (const [c, E, N, Z] of P) { const g = gmin.get(cell(E, N)); (by[c] ||= { n: 0, dz: [] }).n++; if (g !== undefined) by[c].dz.push(Z - g); }
      const q = (a, f) => { if (!a.length) return null; a.sort((x, y) => x - y); return +a[Math.floor(f * (a.length - 1))].toFixed(1); };
      const hist = Object.fromEntries(Object.entries(by).map(([c, o]) => [c, { n: o.n, p10: q(o.dz, 0.1), p50: q(o.dz, 0.5), p90: q(o.dz, 0.9) }]));
      self.postMessage({ id, n, fmt, hist });
      return;
    }
    if (mode === 'ground') {
      // só os pontos de solo (classe 2), em [leste, norte, altitude] relativos à origem: base das ruas 3D
      const g = [];
      for (let i = 0; i < n; i++) {
        laz.getPoint(ptPtr);
        const v = new DataView(M.HEAPU8.buffer, ptPtr, len);
        const c = ext ? v.getUint8(clsOff) : v.getUint8(clsOff) & 31;
        if (c !== 2) continue;
        g.push(v.getInt32(0, true) * sx + ox - origin[0], v.getInt32(4, true) * sy + oy - origin[1], v.getInt32(8, true) * sz + oz);
      }
      laz.delete(); M._free(ptPtr); M._free(filePtr);
      const pts = new Float32Array(g);
      self.postMessage({ id, n, pts }, [pts.buffer]);
      return;
    }

    const pos = new Float32Array(n * 3);
    const rgb = new Uint16Array(n * 3);
    const cls = new Uint8Array(n * 3);
    const gnd = new Uint8Array(n);
    let maxC = 0;
    for (let i = 0; i < n; i++) {
      laz.getPoint(ptPtr);
      const v = new DataView(M.HEAPU8.buffer, ptPtr, len);
      const E = v.getInt32(0, true) * sx + ox;
      const N = v.getInt32(4, true) * sy + oy;
      const Z = v.getInt32(8, true) * sz + oz;
      // three.js: x = leste, y = altitude, z = -norte (relativo à origem local)
      pos[i * 3] = E - origin[0];
      pos[i * 3 + 1] = Z;
      pos[i * 3 + 2] = -(N - origin[1]);
      if (rgbOff !== undefined) {
        const r = v.getUint16(rgbOff, true), g = v.getUint16(rgbOff + 2, true), b = v.getUint16(rgbOff + 4, true);
        rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
        if (r > maxC) maxC = r; if (g > maxC) maxC = g; if (b > maxC) maxC = b;
      }
      const c = ext ? v.getUint8(clsOff) : v.getUint8(clsOff) & 31;
      gnd[i] = c === 2 ? 1 : 0;
      const cc = CLASS_RGB[c] || [200, 200, 200];
      cls[i * 3] = cc[0]; cls[i * 3 + 1] = cc[1]; cls[i * 3 + 2] = cc[2];
    }
    laz.delete();
    M._free(ptPtr);
    M._free(filePtr);

    // RGB pode vir em 8 ou 16 bits: normaliza para 0–255
    const color = new Uint8Array(n * 3);
    const shift = maxC > 255 ? 8 : 0;
    for (let i = 0; i < n * 3; i++) color[i] = rgb[i] >> shift;

    self.postMessage({ id, n, pos, color, cls, gnd }, [pos.buffer, color.buffer, cls.buffer, gnd.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
