/* ============================================================================
   GATECRAFT :: script.js — fixed-grid digital logic workbench +
   double-buffered tick engine (feedback-safe). Zero console noise.

   DATA MODEL
   - gates:  Map<id, { id, type, gx, gy, value }>; 1 grid cell = 40px
   - wires:  Map<id, { id, fromId, toId, toPin }>  — toId is a gate id, toPin
     is the input-pin index; value is DERIVED from the driving gate.
   - Pin geometry (40px cell, gate fills its cell):
       out pin  = (gx*40 + 40, gy*40 + 20)
       in  pin0 = (gx*40,     gy*40 + 10)   (2-input gates)
       in  pin1 = (gx*40,     gy*40 + 30)
       1-input  = (gx*40,     gy*40 + 20)
   - Double-buffered tick: read every gate's inputs from the PREVIOUS tick's
     gate.value, compute ALL next outputs into a buffer, then commit. No
     recursive getOutput → SR-latch / oscillator cannot stack-overflow.
============================================================================= */
'use strict';

(function () {
  const CELL = 40;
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
    led:   { ins: 1, outs: 0, label: '●' },
  };

  /* ------------------------------------------------------------------ *
   * STATE
   * ------------------------------------------------------------------ */
  let gates = new Map();
  let wires = new Map();
  let idSeq = 1;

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
   'btn-play','btn-step','tick-speed','btn-preset-half','btn-preset-sr',
   'btn-export','btn-import','import-file','timing-canvas','btn-clear-wave'].forEach((id)=>{ els[id]=document.getElementById(id); });

  const layerWires = els['layer-wires'];
  const layerGates = els['layer-gates'];
  const layerGhost = els['layer-ghost'];

  /* ------------------------------------------------------------------ *
   * SMALL HELPERS
   * ------------------------------------------------------------------ */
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
    return { x: p.x, y: p.y + (i === 0 ? 10 : 30) };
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

  /* ------------------------------------------------------------------ *
   * GATE FACTORY + RENDER
   * ------------------------------------------------------------------ */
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
      grp.appendChild(svgEl('circle', { cx: ip.x, cy: ip.y, r: 5, 'class': 'pin pin-in', 'data-gate': g.id, 'data-pin': i, 'data-role': 'in' }));
    }
    // output pin
    if (SPEC[g.type].outs) {
      const op = outPin(g);
      grp.appendChild(svgEl('circle', { cx: op.x, cy: op.y, r: 5, 'class': 'pin pin-out', 'data-gate': g.id, 'data-pin': 0, 'data-role': 'out' }));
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

  function updateStatus() {
    if (!els['gc-status']) return;
    els['gc-status'].textContent = (playing ? 'RUNNING' : 'PAUSED') + ' · ' + tickHz + ' HZ' +
      (wires.size ? ' · ' + wires.size + ' WIRE' + (wires.size === 1 ? '' : 'S') : '');
  }

  /* ------------------------------------------------------------------ *
   * DOUBLE-BUFFERED TICK ENGINE  (README Q1)
   * ------------------------------------------------------------------ */
  function evaluateGate(type, ins, current) {
    switch (type) {
      case 'input': return current;              // user-driven toggle, held between ticks
      case 'clock': return current ? 0 : 1;      // oscillates every tick
      case 'and':   return (ins[0] && ins[1]) ? 1 : 0;
      case 'or':    return (ins[0] || ins[1]) ? 1 : 0;
      case 'not':   return ins[0] ? 0 : 1;
      case 'xor':   return (ins[0] !== ins[1]) ? 1 : 0;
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
    recordWave();
    repaintValues();
  }

  /* ------------------------------------------------------------------ *
   * LIVE SQUARE-WAVE TIMING DIAGRAM (Canvas)
   * ------------------------------------------------------------------ */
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

  /* ------------------------------------------------------------------ *
   * PLACEMENT / DELETION / WIRING INTERACTION
   * ------------------------------------------------------------------ */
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
    const g = addGate(type, gx, gy);
    render();
    repaintValues();
    autosave();
    toast(type.toUpperCase() + ' PLACED AT ' + (gx+1) + ',' + (gy+1));
  }

  function deleteGate(id) {
    const g = gateById(id);
    if (!g) return;
    // cleanly remove every wire touching this gate (README Q2)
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
    wireGhost = svgEl('path', { 'class': 'wire ghost', fill: 'none', 'data-ghost': '1' });
    layerGhost.appendChild(wireGhost);
  }
  function updateGhost(px, py) {
    if (!wireGhost) return;
    const a = outPin(gateById(wiring.fromId));
    const dx = Math.max(24, Math.abs(py - a.y) * 0 + 30);
    wireGhost.setAttribute('d', 'M ' + a.x + ' ' + a.y + ' C ' + (a.x+dx) + ' ' + a.y + ', ' + (px-dx) + ' ' + py + ', ' + px + ' ' + py);
    ghostMoved = true;
  }
  function finishWire(toGateId, toPin) {
    if (!wiring || wiring.fromId === toGateId) { cancelWire(); return; }
    const g = gateById(toGateId);
    if (!g || SPEC[g.type].ins <= toPin) { cancelWire(); return; }
    addWire(wiring.fromId, toGateId, toPin);
    cancelWire();
    render();
    repaintValues();
    autosave();
  }
  function cancelWire() {
    wiring = null;
    if (wireGhost && wireGhost.parentNode) wireGhost.parentNode.removeChild(wireGhost);
    wireGhost = null;
  }

  /* ---- pointer handling on the SVG ---------------------------------- */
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
      selectedId = gate.id;
      dragging = { id: gate.id, startGx: gate.gx, startGy: gate.gy, startX: pt.x, startY: pt.y, moved: false };
      els['gc-svg'].setPointerCapture && els['gc-svg'].setPointerCapture(ev.pointerId);
      render();
      repaintValues();
      return;
    }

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
      if (!dragging.moved && Math.hypot(pt.x - dragging.startX, pt.y - dragging.startY) > 6) {
        dragging.moved = true;
      }
      if (dragging.moved) {
        const c = cellFromPoint(pt.x, pt.y);
        const g = gateById(dragging.id);
        if (g && (c.gx !== g.gx || c.gy !== g.gy)) {
          let occupied = false;
          gates.forEach(function (other) { if (other.id !== g.id && other.gx === c.gx && other.gy === c.gy) occupied = true; });
          if (!occupied) {
            g.gx = c.gx;
            g.gy = c.gy;
            render();
            repaintValues();
          }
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
    } else {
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
    wires.delete(id);
    render(); repaintValues(); autosave();
    toast('WIRE REMOVED.', 'info');
  });

  document.addEventListener('keydown', function (ev) {
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && selectedId) {
      ev.preventDefault();
      deleteGate(selectedId);
    }
    if (ev.key === 'Escape') { cancelWire(); selectedId = null; render(); }
    if (ev.key === ' ' && !/input|select/i.test((document.activeElement||{}).tagName||'')) {
      ev.preventDefault(); stepOnce();
    }
  });

  /* ------------------------------------------------------------------ *
   * SAVE / LOAD / PRESETS  (CP3)
   * ------------------------------------------------------------------ */
  function snapshot() {
    return {
      version: 1,
      idSeq: idSeq,
      gates: [...gates.values()].map(function (g) { return { id: g.id, type: g.type, gx: g.gx, gy: g.gy, value: g.value }; }),
      wires: [...wires.values()].map(function (w) { return { fromId: w.fromId, toId: w.toId, toPin: w.toPin }; })
    };
  }
  function applySnapshot(data) {
    cancelWire();
    gates = new Map(); wires = new Map();
    (data.gates || []).forEach(function (g) { addGate(g.type, g.gx, g.gy); });
    // re-map original ids: addGate returns new ids, so build an old->new map
    const remap = {};
    (data.gates || []).forEach(function (g, i) { remap[g.id] = [...gates.keys()][i]; });
    (data.wires || []).forEach(function (w) {
      const f = remap[w.fromId], t = remap[w.toId];
      if (f && t) addWire(f, t, w.toPin);
    });
    if (typeof data.idSeq === 'number') idSeq = data.idSeq + 1; // stop imported ids from clashing (Q2)
    selectedId = null;
    render(); repaintValues();
    clearWave();
  }
  function loadPreset(type) {
    let data = null;
    if (type === 'half') data = halfAdder();
    else data = srLatch();
    applySnapshot(data);
    autosave();
    toast((type === 'half' ? 'HALF ADDER' : 'SR-LATCH') + ' LOADED.', 'ok');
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

  function autosave() { try { localStorage.setItem(SAVE_KEY, JSON.stringify(snapshot())); } catch (e) {} }
  function restore() {
    let data = null;
    try { data = JSON.parse(localStorage.getItem(SAVE_KEY)); } catch (e) { data = null; }
    if (data && Array.isArray(data.gates)) { applySnapshot(data); return; }
    loadPreset('half'); // default demo board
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

  /* ------------------------------------------------------------------ *
   * PALETTE + CONTROLS
   * ------------------------------------------------------------------ */
  function wirePalette() {
    document.querySelectorAll('.pal').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const type = btn.getAttribute('data-gate');
        placing = (placing === type) ? null : type;
        document.querySelectorAll('.pal').forEach(function (b) {
          b.setAttribute('aria-pressed', String(b === btn && placing));
          b.classList.toggle('active', b === btn && placing);
        });
        els['gc-svg'].style.cursor = placing ? 'copy' : 'crosshair';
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
    els['btn-preset-half'].addEventListener('click', function () { loadPreset('half'); });
    els['btn-preset-sr'].addEventListener('click', function () { loadPreset('sr'); });
    els['btn-export'].addEventListener('click', exportJSON);
    els['btn-import'].addEventListener('click', function () { els['import-file'].click(); });
    els['import-file'].addEventListener('change', importJSON);
    if (els['btn-clear-wave']) els['btn-clear-wave'].addEventListener('click', clearWave);
  }

  /* ------------------------------------------------------------------ *
   * BOOT
   * ------------------------------------------------------------------ */
  function boot() {
    wirePalette();
    wireControls();
    restore();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
