'use strict';

(function () {
  const CELL = 52;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SAVE_KEY = 'gatecraft.board.v1';
  const HZ_OPTIONS = [1, 2, 5, 10, 25, 50];

  // pin counts per gate type (inputs / outputs)
  const SPEC = {
    input: { ins: 0, outs: 1, label: 'T' },
    clock: { ins: 0, outs: 1, label: '⏱' },
    and:   { ins: 2, outs: 1, label: '&' },
    or:    { ins: 2, outs: 1, label: '≥1' },
    not:   { ins: 1, outs: 1, label: "1'" },
    xor:   { ins: 2, outs: 1, label: '⊕' },
    nand:  { ins: 2, outs: 1, label: '⊼' },
    nor:   { ins: 2, outs: 1, label: '⊽' },
    led:   { ins: 1, outs: 0, label: '●' },
  };
  const GATE_KEYS = ['input', 'clock', 'and', 'or', 'not', 'xor', 'nand', 'nor', 'led'];

  // STATE
  let gates = new Map();
  let wires = new Map();
  let idSeq = 1;
  let tickCount = 0;
  let historyUndo = [];
  let historyRedo = [];

  let selectedId = null;        // gate selected for deletion / wire origin
  let placing = null;          // gate type currently being placed (from palette)
  let wiring = null;          // { fromId, fromPin } pending wire start
  let dragging = null;        // { id, startGx, startGy, startX, startY, moved }
  let wireGhost = null;       // <path> preview while wiring
  let ghostMoved = false;

  let playing = false;
  let timer = null;
  let tickHz = 5;
  const WAVE_MAX = 64;
  let waveHistory = [];       // array of Maps/objects { id -> 0|1 }

  const els = {};
  ['gc-svg','layer-wires','layer-gates','layer-ghost','gc-status','toast-region',
   'btn-play','btn-step','tick-speed','board-size','btn-undo','btn-redo','btn-truth',
   'btn-preset-half','btn-preset-sr','btn-preset-osc','btn-preset-gated',
   'btn-share','btn-export-png','btn-export','btn-import','btn-clear','import-file',
   'timing-canvas','btn-clear-wave','truth-modal','btn-close-truth','truth-body','truth-note'].forEach((id)=>{ els[id]=document.getElementById(id); });

  const layerWires = els['layer-wires'];
  const layerGates = els['layer-gates'];
  const layerGhost = els['layer-ghost'];

  // SMALL HELPERS
  function svgEl(tag, attrs) {
    const e = document.createElementNS(SVG_NS, tag);
    if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }
  function gatePos(g) { return { x: g.gx * CELL, y: g.gy * CELL }; }
  function outPin(g)   { const p = gatePos(g); return { x: p.x + CELL, y: p.y + CELL/2 }; }
  function inPin(g, i) {
    const p = gatePos(g);
    if (SPEC[g.type].ins === 1) return { x: p.x, y: p.y + CELL/2 };
    return { x: p.x, y: p.y + (i === 0 ? 14 : CELL - 14) };
  }
  function gateById(id) { return gates.get(id); }
  function nextId() { return 'n' + (idSeq++); }
  function toast(msg, kind) {
    if (!els['toast-region']) return;
    const t = document.createElement('div');
    t.className = 'toast' + (kind ? ' ' + kind : '');
    t.textContent = msg;
    els['toast-region'].appendChild(t);
    setTimeout(function(){ if (t.parentNode) t.remove(); }, 3200);
  }
  function svgPoint(ev) {
    const pt = els['gc-svg'].createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    const m = els['gc-svg'].getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = pt.matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }

  // GATE FACTORY + RENDER
  function addGate(type, gx, gy) {
    const id = nextId();
    const g = { id, type, gx, gy, value: type === 'input' ? 0 : 0 };
    gates.set(id, g);
    return g;
  }
  function addWire(fromId, toId, toPin) {
    // one wire per input pin: replace any existing wire into the same pin
    wires.forEach(function (w) {
      if (w.toId === toId && w.toPin === toPin) wires.delete(w.id);
    });
    const id = nextId();
    const w = { id, fromId: fromId, toId: toId, toPin: toPin };
    wires.set(id, w);
    return w;
  }

  function render() {
    // gates
    layerGates.textContent = '';
    gates.forEach(function (g) {
      layerGates.appendChild(buildGateNode(g));
    });
    // wires
    layerWires.textContent = '';
    wires.forEach(function (w) { layerWires.appendChild(buildWireNode(w)); });
  }

  function buildGateNode(g) {
    const p = gatePos(g);
    const grp = svgEl('g', { 'class': 'gate gate-' + g.type + (g.id === selectedId ? ' selected' : ''), 'data-id': g.id, tabindex: '0' });
    grp.setAttribute('role', 'button');
    grp.setAttribute('aria-label', g.type + ' gate at ' + (g.gx+1) + ',' + (g.gy+1));
    grp.appendChild(svgEl('rect', {
      x: p.x + 2, y: p.y + 2, width: CELL - 4, height: CELL - 4,
      rx: 6, 'class': 'body'
    }));
    const t = svgEl('text', { x: p.x + CELL/2, y: p.y + CELL/2 + 5, 'class': 'sym' });
    t.textContent = SPEC[g.type].label;
    grp.appendChild(t);

    // input pins
    for (let i = 0; i < SPEC[g.type].ins; i++) {
      const ip = inPin(g, i);
      grp.appendChild(svgEl('circle', { cx: ip.x, cy: ip.y, r: 6.5, 'class': 'pin pin-in', 'data-gate': g.id, 'data-pin': i, 'data-role': 'in' }));
    }
    // output pin
    if (SPEC[g.type].outs) {
      const op = outPin(g);
      grp.appendChild(svgEl('circle', { cx: op.x, cy: op.y, r: 6.5, 'class': 'pin pin-out', 'data-gate': g.id, 'data-pin': 0, 'data-role': 'out' }));
    }
    return grp;
  }

  function wirePath(w) {
    const a = outPin(gateById(w.fromId));
    const b = inPin(gateById(w.toId), w.toPin);
    const dx = Math.max(24, Math.abs(b.x - a.x) / 2);
    return 'M ' + a.x + ' ' + a.y +
           ' C ' + (a.x + dx) + ' ' + a.y + ', ' + (b.x - dx) + ' ' + b.y + ', ' + b.x + ' ' + b.y;
  }
  function buildWireNode(w) {
    const hi = Boolean(gateById(w.fromId) && gateById(w.fromId).value);
    const path = svgEl('path', { d: wirePath(w), 'class': 'wire' + (hi ? ' hi' : ' lo'), 'data-id': w.id, fill: 'none' });
    return path;
  }

  function repaintValues() {
    // reflect HIGH/LOW on wires, pins, LEDs
    wires.forEach(function (w) {
      const node = layerWires.querySelector('[data-id="' + w.id + '"]');
      if (node) node.setAttribute('class', 'wire ' + (gateById(w.fromId) && gateById(w.fromId).value ? 'hi' : 'lo'));
    });
    gates.forEach(function (g) {
      const grp = layerGates.querySelector('g[data-id="' + g.id + '"]');
      if (!grp) return;
      const out = grp.querySelector('.pin-out');
      if (out) out.setAttribute('class', 'pin pin-out ' + (g.value ? 'hi' : 'lo'));
      if (g.type === 'led') {
        const body = grp.querySelector('.body');
        if (body) body.setAttribute('class', 'body ' + (g.value ? 'led-on' : 'led-off'));
      }
      const ins = grp.querySelectorAll('.pin-in');
      ins.forEach(function (pin, idx) {
        const wire = wireInto(g.id, idx);
        const v = wire ? gateById(wire.fromId) ? gateById(wire.fromId).value : 0 : 0;
        pin.setAttribute('class', 'pin pin-in ' + (v ? 'hi' : 'lo'));
      });
    });
    updateStatus();
  }

  function wireInto(gateId, pin) {
    let found = null;
    wires.forEach(function (w) { if (w.toId === gateId && w.toPin === pin) found = w; });
    return found;
  }

  function hasCycle() {
    const adj = new Map();
    wires.forEach(function (w) {
      if (!adj.has(w.fromId)) adj.set(w.fromId, []);
      adj.get(w.fromId).push(w.toId);
    });
    const state = new Map();
    function dfs(u) {
      state.set(u, 1);
      const next = adj.get(u) || [];
      for (let i = 0; i < next.length; i++) {
        const v = next[i];
        if (state.get(v) === 1) return true;
        if (!state.has(v) && dfs(v)) return true;
      }
      state.set(u, 2);
      return false;
    }
    for (const id of gates.keys()) {
      if (!state.has(id) && dfs(id)) return true;
    }
    return false;
  }

  function updateStatus() {
    if (!els['gc-status']) return;
    const tStr = String(tickCount).padStart(4, '0');
    els['gc-status'].textContent = (playing ? 'RUNNING' : 'PAUSED') + ' · ' + tickHz + ' HZ · TICK ' + tStr +
      ' · ' + gates.size + 'G/' + wires.size + 'W' + (hasCycle() ? ' · FEEDBACK' : '');
  }

  // DOUBLE-BUFFERED TICK ENGINE
  function evaluateGate(type, ins, current) {
    switch (type) {
      case 'input': return current;              // user-driven toggle, held between ticks
      case 'clock': return current ? 0 : 1;      // oscillates every tick
      case 'and':   return (ins[0] && ins[1]) ? 1 : 0;
      case 'or':    return (ins[0] || ins[1]) ? 1 : 0;
      case 'not':   return ins[0] ? 0 : 1;
      case 'xor':   return (ins[0] !== ins[1]) ? 1 : 0;
      case 'nand':  return (ins[0] && ins[1]) ? 0 : 1;
      case 'nor':   return (ins[0] || ins[1]) ? 0 : 1;
      case 'led':   return ins[0] ? 1 : 0;      // output mirrors its input (for display)
      default:      return 0;
    }
  }

  /**
   * ONE discrete tick. Every gate reads the PREVIOUS tick's wire values
   * (gate.value is still last tick's) and writes into a next-buffer,
   * which is committed only after ALL gates are evaluated. No recursion.
   */
  function stepSimulation() {
    const next = new Map();
    gates.forEach(function (g) {
      const ins = [];
      for (let i = 0; i < SPEC[g.type].ins; i++) {
        const w = wireInto(g.id, i);
        const src = w ? gateById(w.fromId) : null;
        ins.push(src ? src.value : 0);          // read previous tick's state
      }
      next.set(g.id, evaluateGate(g.type, ins, g.value));
    });
    // commit the buffer (this is the "write to next" half of double buffering)
    next.forEach(function (v, id) { const g = gateById(id); if (g) g.value = v; });
    tickCount += 1;
    recordWave();
    repaintValues();
  }

  // LIVE SQUARE-WAVE TIMING DIAGRAM (Canvas)
  function watchedGates() {
    const out = [];
    gates.forEach(function (g) {
      if (g.type === 'clock' || g.type === 'input' || g.type === 'led') out.push(g);
    });
    return out.slice(0, 5);
  }
  function recordWave() {
    const snap = {};
    watchedGates().forEach(function (g) { snap[g.id] = g.value ? 1 : 0; });
    waveHistory.push(snap);
    if (waveHistory.length > WAVE_MAX) waveHistory.shift();
    drawWave();
  }
  function clearWave() {
    waveHistory = [];
    drawWave();
  }
  function drawWave() {
    const c = els['timing-canvas'];
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    const list = watchedGates();
    if (!list.length) return;
    const labelW = 64;
    const plotW = W - labelW - 8;
    const rowH = H / list.length;
    const stepX = plotW / Math.max(1, WAVE_MAX - 1);

    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';

    list.forEach(function (g, idx) {
      const yTop = idx * rowH + 4;
      const yBot = (idx + 1) * rowH - 4;
      const yMid = (yTop + yBot) / 2;
      // label
      ctx.fillStyle = g.value ? '#16A34A' : '#7A8095';
      const tag = (g.type === 'clock' ? 'CLK' : (g.type === 'led' ? 'LED' : 'IN')) + ':' + g.id;
      ctx.fillText(tag.slice(0, 8), 6, yMid);

      // baseline
      ctx.strokeStyle = 'rgba(42,48,64,0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(labelW, yBot);
      ctx.lineTo(W - 8, yBot);
      ctx.stroke();

      if (!waveHistory.length) return;
      ctx.strokeStyle = g.type === 'clock' ? '#FACC15' : (g.type === 'led' ? '#16A34A' : '#7DD3FC');
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (let t = 0; t < waveHistory.length; t++) {
        const val = waveHistory[t][g.id] ? 1 : 0;
        const x = labelW + t * stepX;
        const y = val ? yTop : yBot;
        if (t === 0) {
          ctx.moveTo(x, y);
        } else {
          const prevY = (waveHistory[t - 1][g.id] ? 1 : 0) ? yTop : yBot;
          if (prevY !== y) ctx.lineTo(x, prevY); // crisp square-wave vertical edge
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    });
  }

  function play()  {
    if (playing) return;
    playing = true;
    timer = setInterval(stepSimulation, 1000 / tickHz);
    els['btn-play'].textContent = '⏸ PAUSE';
    els['btn-play'].setAttribute('aria-pressed', 'true');
    updateStatus();
  }
  function pause() {
    if (!playing) return;
    playing = false;
    clearInterval(timer); timer = null;
    els['btn-play'].textContent = '▶ PLAY';
    els['btn-play'].setAttribute('aria-pressed', 'false');
    updateStatus();
  }
  function stepOnce() { pause(); stepSimulation(); }

  // PLACEMENT / DELETION / WIRING INTERACTION
  function cellFromPoint(px, py) {
    const gx = Math.max(0, Math.min(29, Math.floor(px / CELL)));
    const gy = Math.max(0, Math.min(17, Math.floor(py / CELL)));
    return { gx, gy };
  }

  function gateAt(px, py) {
    let hit = null;
    gates.forEach(function (g) {
      const p = gatePos(g);
      if (px >= p.x && px < p.x + CELL && py >= p.y && py < p.y + CELL) hit = g;
    });
    return hit;
  }

  function placeGate(type, gx, gy) {
    // occupy the cell?
    let occupied = false;
    gates.forEach(function (g) { if (g.gx === gx && g.gy === gy) occupied = true; });
    if (occupied) { toast('CELL OCCUPIED — PICK AN EMPTY GRID SLOT.', 'warn'); return; }
    pushHistory();
    const g = addGate(type, gx, gy);
    render();
    repaintValues();
    autosave();
    toast(type.toUpperCase() + ' PLACED AT ' + (gx+1) + ',' + (gy+1));
  }

  function deleteGate(id) {
    const g = gateById(id);
    if (!g) return;
    pushHistory();
    // cleanly remove every wire touching this gate
    let removed = 0;
    wires.forEach(function (w, wid) { if (w.fromId === id || w.toId === id) { wires.delete(wid); removed += 1; } });
    gates.delete(id);
    if (selectedId === id) selectedId = null;
    render();
    repaintValues();
    autosave();
    toast('GATE REMOVED — ' + removed + ' WIRES CLEANED UP.', 'info');
  }

  function beginWire(gateId, pinIndex) {
    wiring = { fromId: gateId };
    ghostMoved = false;
    wireGhost = svgEl('path', { 'class': 'wire ghost', fill: 'none', 'data-ghost': '1' });
    layerGhost.appendChild(wireGhost);
    layerGates.querySelectorAll('.pin-in').forEach(function (pinEl) {
      if (pinEl.getAttribute('data-gate') !== gateId) pinEl.classList.add('targetable');
    });
  }
  function updateGhost(px, py) {
    if (!wireGhost) return;
    const a = outPin(gateById(wiring.fromId));
    const dx = Math.max(24, Math.abs(py - a.y) * 0 + 30);
    wireGhost.setAttribute('d', 'M ' + a.x + ' ' + a.y + ' C ' + (a.x+dx) + ' ' + a.y + ', ' + (px-dx) + ' ' + py + ', ' + px + ' ' + py);
    if (Math.hypot(px - a.x, py - a.y) > 8) ghostMoved = true;
  }
  function finishWire(toGateId, toPin) {
    if (!wiring || wiring.fromId === toGateId) { cancelWire(); return; }
    const g = gateById(toGateId);
    if (!g || SPEC[g.type].ins <= toPin) { cancelWire(); return; }
    pushHistory();
    addWire(wiring.fromId, toGateId, toPin);
    cancelWire();
    render();
    repaintValues();
    autosave();
  }
  function cancelWire() {
    wiring = null;
    ghostMoved = false;
    layerGates.querySelectorAll('.pin-in.targetable').forEach(function (pinEl) {
      pinEl.classList.remove('targetable');
    });
    if (wireGhost && wireGhost.parentNode) wireGhost.parentNode.removeChild(wireGhost);
    wireGhost = null;
  }

  // pointer handling on the SVG
  els['gc-svg'].addEventListener('pointerdown', function (ev) {
    const pt = svgPoint(ev);
    const target = ev.target;

    // pin hit?
    if (target.hasAttribute && target.hasAttribute('data-role')) {
      const role = target.getAttribute('data-role');
      const gid = target.getAttribute('data-gate');
      const pin = Number(target.getAttribute('data-pin'));
      const g = gateById(gid);
      if (role === 'out') {
        if (g && g.value === 1 && g.type === 'input') {
          // toggling an input via its output is ambiguous — treat as wire origin
        }
        beginWire(gid, 0);
        updateGhost(pt.x, pt.y);
        els['gc-svg'].setPointerCapture && els['gc-svg'].setPointerCapture(ev.pointerId);
        return;
      }
      if (role === 'in') {
        if (wiring) finishWire(gid, pin);
        else { selectedId = gid; render(); }
        return;
      }
    }

    // gate body hit?
    const gate = gateAt(pt.x, pt.y);
    if (gate) {
      if (wiring) cancelWire();
      selectedId = gate.id;
      const gp = gatePos(gate);
      dragging = { id: gate.id, offsetX: pt.x - gp.x, offsetY: pt.y - gp.y, startX: pt.x, startY: pt.y, moved: false, pushed: false };
      els['gc-svg'].setPointerCapture && els['gc-svg'].setPointerCapture(ev.pointerId);
      render();
      repaintValues();
      return;
    }

    if (wiring) { cancelWire(); return; }

    // empty cell → place selected gate type
    if (placing) {
      const c = cellFromPoint(pt.x, pt.y);
      placeGate(placing, c.gx, c.gy);
    } else {
      selectedId = null;
      render();
    }
  });

  els['gc-svg'].addEventListener('pointermove', function (ev) {
    const pt = svgPoint(ev);
    if (dragging) {
      if (!dragging.moved && Math.hypot(pt.x - dragging.startX, pt.y - dragging.startY) > 4) {
        dragging.moved = true;
      }
      if (dragging.moved) {
        const g = gateById(dragging.id);
        if (g) {
          if (!dragging.pushed) { pushHistory(); dragging.pushed = true; }
          g.gx = Math.max(0, Math.min(29, (pt.x - dragging.offsetX) / CELL));
          g.gy = Math.max(0, Math.min(17, (pt.y - dragging.offsetY) / CELL));
          render();
          repaintValues();
        }
      }
      return;
    }
    if (!wiring) return;
    updateGhost(pt.x, pt.y);
  });
  els['gc-svg'].addEventListener('pointerup', function (ev) {
    if (dragging) {
      const g = gateById(dragging.id);
      if (g && !dragging.moved && g.type === 'input') {
        g.value = g.value ? 0 : 1; // click without drag toggles input
        render();
        repaintValues();
      }
      autosave();
      dragging = null;
      return;
    }
    if (!wiring) return;
    const pt = svgPoint(ev);
    // did we release over an input pin?
    const target = document.elementFromPoint(ev.clientX, ev.clientY);
    if (target && target.hasAttribute && target.hasAttribute('data-role') && target.getAttribute('data-role') === 'in') {
      finishWire(target.getAttribute('data-gate'), Number(target.getAttribute('data-pin')));
    } else if (ghostMoved) {
      cancelWire();
    }
  });
  els['gc-svg'].addEventListener('pointerleave', function () {
    if (wiring) cancelWire();
    if (dragging) { autosave(); dragging = null; }
  });

  // click an existing wire to delete it
  layerWires.addEventListener('click', function (ev) {
    const id = ev.target.getAttribute('data-id');
    if (!id || ev.target.getAttribute('data-ghost')) return;
    pushHistory();
    wires.delete(id);
    render(); repaintValues(); autosave();
    toast('WIRE REMOVED.', 'info');
  });

  function selectPaletteGate(type) {
    placing = (placing === type) ? null : type;
    document.querySelectorAll('.pal').forEach(function (b) {
      const match = b.getAttribute('data-gate') === type && !!placing;
      b.setAttribute('aria-pressed', String(match));
      b.classList.toggle('active', match);
    });
    els['gc-svg'].style.cursor = placing ? 'copy' : 'crosshair';
  }

  document.addEventListener('keydown', function (ev) {
    const tag = (document.activeElement || {}).tagName || '';
    if (/input|textarea|select/i.test(tag)) return;
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
      ev.preventDefault();
      if (ev.shiftKey) redoCircuit(); else undoCircuit();
      return;
    }
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && selectedId) {
      ev.preventDefault();
      deleteGate(selectedId);
      return;
    }
    if (ev.key === 'Escape') {
      if (els['truth-modal'] && !els['truth-modal'].hidden) { closeTruthTable(); return; }
      cancelWire(); selectedId = null; selectPaletteGate(null); render();
      return;
    }
    if (ev.key === ' ') { ev.preventDefault(); playing ? pause() : play(); return; }
    if (ev.key === 's' || ev.key === 'S' || ev.key === '.') { ev.preventDefault(); stepOnce(); return; }
    if (ev.key === 't' || ev.key === 'T') { ev.preventDefault(); openTruthTable(); return; }
    const idx = Number(ev.key) - 1;
    if (ev.key >= '1' && ev.key <= '9' && GATE_KEYS[idx]) {
      selectPaletteGate(GATE_KEYS[idx]);
    }
  });

  // SAVE / LOAD / PRESETS  (CP3)
  function snapshot() {
    return {
      version: 1,
      idSeq: idSeq,
      gates: [...gates.values()].map(function (g) { return { id: g.id, type: g.type, gx: g.gx, gy: g.gy, value: g.value }; }),
      wires: [...wires.values()].map(function (w) { return { fromId: w.fromId, toId: w.toId, toPin: w.toPin }; })
    };
  }
  function updateUndoBtns() {
    if (els['btn-undo']) els['btn-undo'].disabled = historyUndo.length === 0;
    if (els['btn-redo']) els['btn-redo'].disabled = historyRedo.length === 0;
  }
  function pushHistory() {
    historyUndo.push(snapshot());
    if (historyUndo.length > 40) historyUndo.shift();
    historyRedo = [];
    updateUndoBtns();
  }
  function undoCircuit() {
    if (!historyUndo.length) { toast('NOTHING TO UNDO.', 'info'); return; }
    historyRedo.push(snapshot());
    applySnapshot(historyUndo.pop());
    autosave();
    updateUndoBtns();
  }
  function redoCircuit() {
    if (!historyRedo.length) { toast('NOTHING TO REDO.', 'info'); return; }
    historyUndo.push(snapshot());
    applySnapshot(historyRedo.pop());
    autosave();
    updateUndoBtns();
  }

  function applySnapshot(data) {
    cancelWire();
    gates = new Map(); wires = new Map();
    (data.gates || []).forEach(function (g) {
      const added = addGate(g.type, g.gx, g.gy);
      added.value = g.value ? 1 : 0;
    });
    // re-map original ids: addGate returns new ids, so build an old->new map
    const remap = {};
    (data.gates || []).forEach(function (g, i) { remap[g.id] = [...gates.keys()][i]; });
    (data.wires || []).forEach(function (w) {
      const f = remap[w.fromId], t = remap[w.toId];
      if (f && t) addWire(f, t, w.toPin);
    });
    if (typeof data.idSeq === 'number') idSeq = data.idSeq + 1; // stop imported ids from clashing (Q2)
    selectedId = null;
    tickCount = 0;
    render(); repaintValues();
    clearWave();
    updateUndoBtns();
  }
  function loadPreset(type) {
    pushHistory();
    let data = null;
    let label = 'SR-LATCH';
    if (type === 'half') { data = halfAdder(); label = 'HALF ADDER'; }
    else if (type === 'osc') { data = oscillator(); label = 'OSCILLATOR'; }
    else if (type === 'gated') { data = gatedLatch(); label = 'GATED LATCH'; }
    else data = srLatch();
    applySnapshot(data);
    autosave();
    toast(label + ' LOADED.', 'ok');
  }
  function clearBoard() {
    pushHistory();
    applySnapshot({ version: 1, idSeq: 1, gates: [], wires: [] });
    autosave();
    toast('BOARD CLEARED.', 'info');
  }

  // IDs are stable within the preset so wires reference them correctly
  function halfAdder() {
    const A = { id:'hA', type:'input', gx:2, gy:3, value:0 };
    const B = { id:'hB', type:'input', gx:2, gy:6, value:0 };
    const X = { id:'hX', type:'xor',   gx:5, gy:4, value:0 };
    const N = { id:'hN', type:'and',   gx:5, gy:5, value:0 };
    const S = { id:'hS', type:'led',   gx:8, gy:4, value:0 };
    const C = { id:'hC', type:'led',   gx:8, gy:5, value:0 };
    const idSeqNext = 100;
    return {
      version: 1, idSeq: idSeqNext,
      gates: [A, B, X, N, S, C],
      wires: [
        { fromId:'hA', toId:'hX', toPin:0 },
        { fromId:'hB', toId:'hX', toPin:1 },
        { fromId:'hA', toId:'hN', toPin:0 },
        { fromId:'hB', toId:'hN', toPin:1 },
        { fromId:'hX', toId:'hS', toPin:0 },
        { fromId:'hN', toId:'hC', toPin:0 },
      ]
    };
  }
  function srLatch() {
    // S/R cross-coupled NOR = (OR → NOT) × 2 — a genuine feedback loop
    const S  = { id:'sS',  type:'input', gx:1, gy:2, value:0 };
    const R  = { id:'sR',  type:'input', gx:1, gy:6, value:0 };
    const O1 = { id:'sO1', type:'or',    gx:3, gy:3, value:0 };
    const N1 = { id:'sN1', type:'not',   gx:4, gy:3, value:0 };
    const O2 = { id:'sO2', type:'or',    gx:3, gy:5, value:0 };
    const N2 = { id:'sN2', type:'not',   gx:4, gy:5, value:0 };
    const Q  = { id:'sQ',  type:'led',   gx:6, gy:3, value:0 };
    const Qb = { id:'sQb', type:'led',   gx:6, gy:5, value:0 };
    return {
      version: 1, idSeq: 200,
      gates: [S, R, O1, N1, O2, N2, Q, Qb],
      wires: [
        { fromId:'sS',  toId:'sO1', toPin:0 }, // S → OR1
        { fromId:'sN2', toId:'sO1', toPin:1 }, // Qb (feedback) → OR1
        { fromId:'sO1', toId:'sN1', toPin:0 }, // OR1 → NOT1 = Q
        { fromId:'sN1', toId:'sQ',  toPin:0 }, // Q → LED
        { fromId:'sR',  toId:'sO2', toPin:0 }, // R → OR2
        { fromId:'sN1', toId:'sO2', toPin:1 }, // Q  (feedback) → OR2
        { fromId:'sO2', toId:'sN2', toPin:0 }, // OR2 → NOT2 = Qb
        { fromId:'sN2', toId:'sQb', toPin:0 }, // Qb → LED
      ]
    };
  }
  function oscillator() {
    // 3-inverter ring oscillator + clock + XOR strobe
    const C  = { id:'oC',  type:'clock', gx:1, gy:2, value:0 };
    const I1 = { id:'oI1', type:'not',   gx:3, gy:4, value:0 };
    const I2 = { id:'oI2', type:'not',   gx:5, gy:4, value:0 };
    const I3 = { id:'oI3', type:'not',   gx:7, gy:4, value:0 };
    const X  = { id:'oX',  type:'xor',   gx:8, gy:2, value:0 };
    const L1 = { id:'oL1', type:'led',   gx:10, gy:4, value:0 };
    const L2 = { id:'oL2', type:'led',   gx:10, gy:2, value:0 };
    return {
      version: 1, idSeq: 300,
      gates: [C, I1, I2, I3, X, L1, L2],
      wires: [
        { fromId:'oI1', toId:'oI2', toPin:0 },
        { fromId:'oI2', toId:'oI3', toPin:0 },
        { fromId:'oI3', toId:'oI1', toPin:0 },
        { fromId:'oI3', toId:'oL1', toPin:0 },
        { fromId:'oC',  toId:'oX',  toPin:0 },
        { fromId:'oI3', toId:'oX',  toPin:1 },
        { fromId:'oX',  toId:'oL2', toPin:0 },
      ]
    };
  }
  function gatedLatch() {
    // Clock-gated SR-Latch using AND + NOR gates
    const S  = { id:'gS',  type:'input', gx:1, gy:2, value:0 };
    const EN = { id:'gEN', type:'input', gx:1, gy:4, value:1 };
    const R  = { id:'gR',  type:'input', gx:1, gy:6, value:0 };
    const A1 = { id:'gA1', type:'and',   gx:3, gy:2, value:0 };
    const A2 = { id:'gA2', type:'and',   gx:3, gy:6, value:0 };
    const N1 = { id:'gN1', type:'nor',   gx:5, gy:3, value:0 };
    const N2 = { id:'gN2', type:'nor',   gx:5, gy:5, value:0 };
    const Q  = { id:'gQ',  type:'led',   gx:8, gy:3, value:0 };
    const Qb = { id:'gQb', type:'led',   gx:8, gy:5, value:0 };
    return {
      version: 1, idSeq: 400,
      gates: [S, EN, R, A1, A2, N1, N2, Q, Qb],
      wires: [
        { fromId:'gS',  toId:'gA1', toPin:0 },
        { fromId:'gEN', toId:'gA1', toPin:1 },
        { fromId:'gR',  toId:'gA2', toPin:0 },
        { fromId:'gEN', toId:'gA2', toPin:1 },
        { fromId:'gA1', toId:'gN1', toPin:0 },
        { fromId:'gN2', toId:'gN1', toPin:1 },
        { fromId:'gA2', toId:'gN2', toPin:0 },
        { fromId:'gN1', toId:'gN2', toPin:1 },
        { fromId:'gN1', toId:'gQ',  toPin:0 },
        { fromId:'gN2', toId:'gQb', toPin:0 },
      ]
    };
  }

  function closeTruthTable() {
    if (els['truth-modal']) els['truth-modal'].hidden = true;
  }
  function openTruthTable() {
    if (!els['truth-modal'] || !els['truth-body']) return;
    const inputs = [...gates.values()].filter(function (g) { return g.type === 'input'; });
    const leds = [...gates.values()].filter(function (g) { return g.type === 'led'; });
    if (!inputs.length || !leds.length) {
      els['truth-note'].textContent = 'Add at least 1 Toggle Input and 1 LED Output to generate a truth table.';
      els['truth-body'].textContent = '';
      els['truth-modal'].hidden = false;
      return;
    }
    const cappedIns = inputs.slice(0, 5);
    const feedback = hasCycle();
    els['truth-note'].textContent = (feedback
      ? 'Sequential/feedback circuit: outputs settled after 12 ticks. '
      : '') + 'Click any row to inject those input bits into the live circuit.';

    const rows = [];
    const total = 1 << cappedIns.length;
    for (let mask = 0; mask < total; mask++) {
      const simVals = new Map();
      gates.forEach(function (g) { simVals.set(g.id, 0); });
      cappedIns.forEach(function (g, idx) {
        simVals.set(g.id, (mask >> (cappedIns.length - 1 - idx)) & 1);
      });
      for (let t = 0; t < 12; t++) {
        const next = new Map();
        gates.forEach(function (g) {
          const ins = [];
          for (let i = 0; i < SPEC[g.type].ins; i++) {
            const w = wireInto(g.id, i);
            ins.push(w ? (simVals.get(w.fromId) || 0) : 0);
          }
          next.set(g.id, evaluateGate(g.type, ins, simVals.get(g.id) || 0));
        });
        next.forEach(function (v, id) { simVals.set(id, v); });
      }
      rows.push({
        inBits: cappedIns.map(function (g) { return simVals.get(g.id) || 0; }),
        outBits: leds.map(function (g) { return simVals.get(g.id) || 0; })
      });
    }

    const tbl = document.createElement('table');
    tbl.className = 'truth-table';
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    cappedIns.forEach(function (g, i) {
      const th = document.createElement('th');
      th.textContent = 'IN ' + (i + 1) + ' (' + g.id + ')';
      hr.appendChild(th);
    });
    leds.forEach(function (g, i) {
      const th = document.createElement('th');
      th.textContent = 'LED ' + (i + 1) + ' (' + g.id + ')';
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    tbl.appendChild(thead);

    const tbody = document.createElement('tbody');
    rows.forEach(function (row) {
      const tr = document.createElement('tr');
      row.inBits.concat(row.outBits).forEach(function (bit) {
        const td = document.createElement('td');
        td.className = bit ? 'hi' : 'lo';
        td.textContent = String(bit);
        tr.appendChild(td);
      });
      tr.addEventListener('click', function () {
        cappedIns.forEach(function (g, i) { g.value = row.inBits[i]; });
        for (let k = 0; k < 6; k++) stepSimulation();
        autosave();
        closeTruthTable();
        toast('INJECTED [' + row.inBits.join(', ') + '] INTO LIVE CIRCUIT.', 'ok');
      });
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    els['truth-body'].textContent = '';
    els['truth-body'].appendChild(tbl);
    els['truth-modal'].hidden = false;
  }

  function shareCircuit() {
    try {
      const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(snapshot()))));
      const url = window.location.origin + window.location.pathname + '#circuit=' + encoded;
      window.history.replaceState(null, '', '#circuit=' + encoded);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () {
          toast('SHAREABLE CIRCUIT URL COPIED.', 'ok');
        }, function () {
          toast('URL HASH UPDATED — COPY FROM ADDRESS BAR.', 'info');
        });
      } else {
        toast('URL HASH UPDATED — COPY FROM ADDRESS BAR.', 'info');
      }
    } catch (e) {
      toast('COULD NOT ENCODE CIRCUIT.', 'warn');
    }
  }

  function autosave() { try { localStorage.setItem(SAVE_KEY, JSON.stringify(snapshot())); } catch (e) {} }
  function restore() {
    if (window.location.hash && window.location.hash.indexOf('#circuit=') === 0) {
      try {
        const raw = decodeURIComponent(escape(atob(window.location.hash.slice(9))));
        const shared = JSON.parse(raw);
        if (shared && Array.isArray(shared.gates)) {
          applySnapshot(shared);
          toast('LOADED SHARED CIRCUIT FROM URL.', 'ok');
          return;
        }
      } catch (e) {}
    }
    let data = null;
    try { data = JSON.parse(localStorage.getItem(SAVE_KEY)); } catch (e) { data = null; }
    if (data && Array.isArray(data.gates)) { applySnapshot(data); return; }
    loadPreset('half'); // default demo board
  }

  function exportPNG() {
    const svg = els['gc-svg'];
    if (!svg) return;
    const w = parseInt(svg.style.width, 10) || 1200;
    const h = parseInt(svg.style.height, 10) || 720;
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(w));
    clone.setAttribute('height', String(h));
    const xml = new XMLSerializer().serializeToString(clone);
    const svgBlob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = function () {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#0B0D13';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      const a = document.createElement('a');
      a.href = c.toDataURL('image/png');
      a.download = 'gatecraft-circuit.png';
      document.body.appendChild(a); a.click(); a.remove();
      toast('CIRCUIT EXPORTED AS PNG.', 'ok');
    };
    img.src = url;
  }

  function exportJSON() {
    const blob = new Blob([JSON.stringify(snapshot(), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'gatecraft-circuit.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function(){ URL.revokeObjectURL(url); }, 1000);
    toast('CIRCUIT EXPORTED AS JSON.', 'ok');
  }
  function importJSON(ev) {
    const f = ev.target.files && ev.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = function () {
      try {
        const data = JSON.parse(String(reader.result));
        if (!Array.isArray(data.gates)) throw new Error('bad');
        applySnapshot(data);
        autosave();
        toast('CIRCUIT IMPORTED — ' + data.gates.length + ' GATES.', 'ok');
      } catch (err) {
        toast('INVALID JSON FILE.', 'warn');
      }
    };
    reader.onerror = function(){ toast('READ FAILED.', 'warn'); };
    reader.readAsText(f);
    ev.target.value = '';
  }

  // PALETTE + CONTROLS
  function wirePalette() {
    document.querySelectorAll('.pal').forEach(function (btn) {
      btn.addEventListener('click', function () {
        selectPaletteGate(btn.getAttribute('data-gate'));
      });
    });
  }
  function wireControls() {
    els['btn-play'].addEventListener('click', function () { playing ? pause() : play(); });
    els['btn-step'].addEventListener('click', stepOnce);
    els['tick-speed'].addEventListener('change', function () {
      tickHz = Number(els['tick-speed'].value) || 5;
      if (playing) { pause(); play(); }
    });
    if (els['btn-undo']) els['btn-undo'].addEventListener('click', undoCircuit);
    if (els['btn-redo']) els['btn-redo'].addEventListener('click', redoCircuit);
    if (els['btn-truth']) els['btn-truth'].addEventListener('click', openTruthTable);
    if (els['btn-close-truth']) els['btn-close-truth'].addEventListener('click', closeTruthTable);
    if (els['truth-modal']) {
      els['truth-modal'].addEventListener('click', function (ev) {
        if (ev.target === els['truth-modal']) closeTruthTable();
      });
    }
    els['btn-preset-half'].addEventListener('click', function () { loadPreset('half'); });
    els['btn-preset-sr'].addEventListener('click', function () { loadPreset('sr'); });
    if (els['btn-preset-osc']) els['btn-preset-osc'].addEventListener('click', function () { loadPreset('osc'); });
    if (els['btn-preset-gated']) els['btn-preset-gated'].addEventListener('click', function () { loadPreset('gated'); });
    if (els['btn-share']) els['btn-share'].addEventListener('click', shareCircuit);
    if (els['btn-export-png']) els['btn-export-png'].addEventListener('click', exportPNG);
    els['btn-export'].addEventListener('click', exportJSON);
    if (els['board-size']) {
      els['board-size'].addEventListener('change', function () {
        const s = Number(els['board-size'].value) || 1;
        const bw = Math.round(1200 * s), bh = Math.round(720 * s);
        els['gc-svg'].style.width = bw + 'px';
        els['gc-svg'].style.height = bh + 'px';
        const rect = els['gc-svg'].querySelector('#layer-grid rect');
        if (rect) { rect.setAttribute('width', String(bw)); rect.setAttribute('height', String(bh)); }
        toast('BOARD SIZE: ' + bw + '×' + bh, 'info');
      });
    }
    els['btn-import'].addEventListener('click', function () { els['import-file'].click(); });
    if (els['btn-clear']) els['btn-clear'].addEventListener('click', clearBoard);
    els['import-file'].addEventListener('change', importJSON);
    if (els['btn-clear-wave']) els['btn-clear-wave'].addEventListener('click', clearWave);
  }

  // BOOT
  function boot() {
    wirePalette();
    wireControls();
    restore();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
