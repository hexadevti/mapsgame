// Camadas de melhoria: cada melhoria visual é um módulo que pode ser ligado/desligado na hora.
// Uma camada é { id, name, desc, group, default, enable(ctx), disable(ctx), update?(ctx, dt) }.
// O estado fica salvo no navegador (localStorage).

const STORE = 'mapsgame.layers.v1';

export class LayerManager {
  constructor(ctx, panel) {
    this.ctx = ctx;
    this.panel = panel;
    this.list = [];
    this.on = new Set();
    try { this.saved = JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { this.saved = {}; }
  }

  add(...layers) {
    for (const l of layers) {
      this.list.push(l);
      const want = this.saved[l.id] ?? l.default ?? true;
      if (want) this.set(l.id, true, false); else l.disable?.(this.ctx);
    }
    this.render();
    return this;
  }

  set(id, on, save = true) {
    const l = this.list.find((x) => x.id === id);
    if (!l || on === this.on.has(id)) return;
    if (on) { this.on.add(id); l.enable?.(this.ctx); } else { this.on.delete(id); l.disable?.(this.ctx); }
    if (save) {
      this.saved[id] = on;
      try { localStorage.setItem(STORE, JSON.stringify(this.saved)); } catch { /* sem armazenamento */ }
    }
    this.ctx.onLayersChanged?.();
  }

  update(dt) {
    for (const l of this.list) if (this.on.has(l.id)) l.update?.(this.ctx, dt);
  }

  // Painel em árvore: `group` é um caminho ('Dados do OSM/Transporte'). Cada nó recolhe/expande (estado salvo)
  // e tem uma caixa que liga/desliga tudo abaixo dele (meio marcada quando só parte está ligada).
  render() {
    const p = this.panel;
    const scroll = p.scrollTop;
    p.innerHTML = '<div class="lp-head"><strong>🗂️ Camadas</strong><button type="button" data-close title="Fechar (L)">✕</button></div>';
    const root = { kids: new Map(), leaves: [] };
    for (const l of this.list) {
      let n = root;
      for (const part of (l.group || 'Outras').split('/')) {
        if (!n.kids.has(part)) n.kids.set(part, { kids: new Map(), leaves: [], path: (n.path ? n.path + '/' : '') + part });
        n = n.kids.get(part);
      }
      n.leaves.push(l);
    }
    const leavesOf = (n) => [...n.leaves, ...[...n.kids.values()].flatMap(leavesOf)];
    const closed = new Set(this.saved['__closed'] || []);
    const leaf = (l) => {
      const label = document.createElement('label');
      label.className = 'lp-leaf';
      label.title = l.desc || '';
      label.innerHTML = `<input type="checkbox" ${this.on.has(l.id) ? 'checked' : ''}/> <span>${l.name}${l.desc ? `<br><small>${l.desc}</small>` : ''}</span>`;
      label.querySelector('input').addEventListener('change', (e) => { this.set(l.id, e.target.checked); this.render(); });
      return label;
    };
    const node = (name, n, depth) => {
      const det = document.createElement('details');
      det.className = `lp-node lp-d${depth}`;
      det.open = !closed.has(n.path);
      const all = leavesOf(n), on = all.filter((l) => this.on.has(l.id)).length;
      const sum = document.createElement('summary');
      sum.innerHTML = `<input type="checkbox" ${on === all.length ? 'checked' : ''}/> <span class="lp-name">${name}</span> <small class="lp-count">${on}/${all.length}</small>`;
      const box = sum.querySelector('input');
      box.indeterminate = on > 0 && on < all.length;
      box.addEventListener('click', (e) => e.stopPropagation()); // marcar não recolhe o nó
      box.addEventListener('change', (e) => { for (const l of all) this.set(l.id, e.target.checked); this.render(); });
      det.appendChild(sum);
      det.addEventListener('toggle', () => {
        if (det.open) closed.delete(n.path); else closed.add(n.path);
        this.saved['__closed'] = [...closed];
        try { localStorage.setItem(STORE, JSON.stringify(this.saved)); } catch { /* sem armazenamento */ }
      });
      const body = document.createElement('div');
      body.className = 'lp-body';
      for (const [k, c] of n.kids) body.appendChild(node(k, c, depth + 1));
      for (const l of n.leaves) body.appendChild(leaf(l));
      det.appendChild(body);
      return det;
    };
    for (const [k, c] of root.kids) p.appendChild(node(k, c, 0));
    p.querySelector('[data-close]').addEventListener('click', () => p.classList.add('hidden'));
    p.scrollTop = scroll;
  }
}
