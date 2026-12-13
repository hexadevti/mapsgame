// Web Worker da simulação do trânsito (life/sim.js). Conversa com life/life.js:
//   página → worker: init {tp} · origin {lat, lng} · kinds {list} · chunks {add, remove} · tp {id, v} · respawn
//                    trip {pts, vt, keep}  (viagem: linha do caminho [x, z, ...] no chão)
//                    pick {o, d}  (depuração: raio do clique; sem raio = solta o veículo escolhido)
//                    step {dt, ts, h, cam, focus, planes, night, bufs}   (bufs = vetores de um quadro já usado, de volta)
//   worker → página: furn {ver, geo, heads, nCtl, count}  (sinalização refeita, antes do quadro que já a usa)
//                    frame {bufs, cnt, nSh, tcnt, sig, furnVer, night, ts, stats}
// Um passo de cada vez: a página só manda o próximo depois de receber o quadro. Os vetores das matrizes vão e
// voltam sem cópia (transferidos).

import { Sim, TP } from './sim.js';
import { MAXV, MAXC, VTYPES } from './common.js';

const sim = new Sim(), free = [];
const alloc = () => ({ mat: new Float32Array(MAXV * 16), col: new Float32Array(MAXV * 3), sh: new Float32Array(MAXV * 16), tmat: new Float32Array(3 * MAXC * 16), tcol: new Float32Array(3 * MAXC * 3),
  vel: new Float32Array(MAXV * 3), shv: new Float32Array(MAXV * 3), tvel: new Float32Array(3 * MAXC * 3) }); // vel: m/s de cada instância
const sendFurn = () => {
  const f = sim.furniture(); if (!f) return;
  const tr = []; if (f.geo) for (const g of Object.values(f.geo)) if (g) for (const a of [g.p, g.n, g.c, g.u]) if (a) tr.push(a.buffer);
  tr.push(f.heads.buffer, f.dheads.buffer);
  postMessage({ type: 'furn', ...f }, tr);
};

onmessage = ({ data: m }) => {
  switch (m.type) {
    case 'init': Object.assign(TP, m.tp); break;
    case 'origin': sim.origin(m.lat, m.lng); sendFurn(); break;
    case 'kinds': sim.setKinds(m.list); sendFurn(); break;
    case 'chunks': sim.setChunks(m.add, m.remove); break; // a sinalização é conferida a cada passo
    case 'tp': sim.setParam(m.id, m.v); break;
    case 'respawn': sim.respawn(); break;
    case 'trip': sim.setTrip(m); break; // viagem: veículo novo no começo do caminho (ou caminho recalculado)
    case 'pick': sim.pick(m.o, m.d); break; // depuração: clique num veículo
    case 'step': {
      if (m.bufs) free.push(m.bufs);
      const b = free.pop() || alloc();
      const out = { ...b, cnt: new Int32Array(VTYPES.length * 2), tcnt: new Int32Array(3), nSh: 0 };
      sim.step(m.dt, m.h, m.cam, m.focus, m.planes, m.night, out);
      sendFurn(); // rede mudou ou a câmera andou: sinalização nova, antes do quadro que a usa
      postMessage({ type: 'frame', bufs: b, cnt: out.cnt, tcnt: out.tcnt, nSh: out.nSh, sig: sim.sigCodes(), sel: sim.selPath(), furnVer: sim.furnVer, night: m.night, ts: m.ts, stats: sim.stats() },
        Object.values(b).map((a) => a.buffer));
      break;
    }
  }
};
