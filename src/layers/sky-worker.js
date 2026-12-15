// Worker do céu físico: calcula a tabela do céu (sky-lut.js) fora da thread principal enquanto o sol anda.
import { buildSky } from './sky-lut.js';

self.onmessage = ({ data: { s, hc } }) => {
  const r = buildSky(s, hc);
  self.postMessage(r, [r.data.buffer]);
};
