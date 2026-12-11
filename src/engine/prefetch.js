// Worker do download de região: percorre o plano (region.js) pedindo cada tile pelas mesmas URLs do motor.
// Quem guarda é o Service Worker (sw.js); tile já guardado volta da cache na hora, então retomar é barato.
// O Overture passa pelo leitor pmtiles do próprio motor (overture.js), para que as faixas de bytes pedidas
// sejam exatamente as que o motor vai pedir depois.
//
// Mensagens: entrada { type: 'start', bbox, sources, from } | { type: 'stop' };
// saída { type: 'progress', done, total, bytes, errors } | { type: 'end', done, total, bytes, errors, stopped }.

import { plan, job } from './region.js';
import { TILEJSON } from './tiles.js';
import { TERRARIUM_URL } from './ground.js';
import { SAT_URL } from './vegetation.js';
import { overtureBuildings } from './overture.js';

const PARALLEL = 8;
let stop = false;

async function get(url) {
  const r = await fetch(url);
  if (r.status === 404 || r.status === 204) { r.body?.cancel(); return 0; } // tile vazio (mar, fora da cobertura)
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.arrayBuffer()).byteLength;
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'stop') { stop = true; return; }
  if (msg.type !== 'start') return;
  stop = false;
  const p = plan(msg.bbox, msg.sources);
  const tpl = (await (await fetch(TILEJSON)).json()).tiles[0];
  const fill = (t, z, x, y) => t.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const one = async ([kind, z, x, y]) => {
    if (kind === 'mvt') return get(fill(tpl, z, x, y));
    if (kind === 'dem') return get(fill(TERRARIUM_URL, z, x, y));
    if (kind === 'sat') return get(SAT_URL(z, x, y));
    if (kind === 'overture') { await overtureBuildings(z, x, y); return 0; }
    return 0;
  };

  let next = msg.from || 0, done = next, bytes = 0, errors = 0, last = 0;
  const report = (type) => self.postMessage({ type, done, total: p.total, bytes, errors, stopped: stop });
  const lane = async () => {
    while (!stop && next < p.total) {
      const j = job(p, next++);
      for (let tries = 0; ; tries++) {
        try { bytes += await one(j); break; }
        catch {
          if (tries >= 2) { errors++; break; }
          await new Promise((r) => setTimeout(r, 1000 * 2 ** tries));
        }
      }
      done++;
      if (performance.now() - last > 300) { last = performance.now(); report('progress'); }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, lane));
  report('end');
};
