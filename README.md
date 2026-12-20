# GateCraft (Lite) — Digital Logic Simulator

**Script Wars 2026 · TASK_05 (DIFFICULT · 400 pts — CP1 150 + CP2 150 + CP3 100)** — pure Vanilla HTML/CSS/JS. No Fabric.js, Konva, or React-Flow.

A fixed-grid logic workbench: place AND/OR/NOT/XOR/Toggle/LED components on a 40px SVG grid, wire output pin → input pin, and run a **double-buffered tick engine** so feedback circuits (SR-Latch, oscillator) simulate reliably — **no recursion, no stack overflow**. Save/load circuits as JSON + localStorage autosave + one-click presets.

## Run it

```
index.html · style.css · script.js · README.md
```
No build step. Open `index.html` (or the live URL) — a Half Adder loads by default; switch to the **SR-LATCH** preset and press **PLAY** to watch a feedback loop tick forever without crashing.

## Live demo

https://yugkartik007.github.io/sw26-gatecraft/

## Screenshot

![SR-Latch preset running at 25 Hz — Q (n111) ON, Qb (n112) OFF, feedback loop stable, zero console errors](assets/sr-latch-running.png)

## Checkpoint coverage

**CP1 — Workspace & Wiring (150):**
- ✅ Place / select / delete AND, OR, NOT, XOR, Toggle Input, LED on a fixed 40px SVG grid
- ✅ Wire by dragging an **output pin → input pin** (one wire per input pin, ghost preview while dragging); click a wire to delete it
- ✅ HIGH (1) = green / LOW (0) = grey on **wires, pins, and LEDs** live (`repaintValues()`)
- ✅ Deleting a gate cleanly removes all its wires (`deleteGate()` — no dangling refs)

**CP2 — Feedback-Safe Tick Engine (150):**
- ✅ **Double-buffered** `stepSimulation()`: every gate reads the *previous* tick's `gate.value`, all next-outputs are buffered in a `Map`, then committed in one pass — so a 2-gate SR-Latch / oscillator cannot recurse or overflow the stack
- ✅ **Play / Pause / Single-Step** + **Tick Speed** (1/2/5/10/25/50 Hz); `Space` = single-step, `Esc` = cancel wire
- ✅ Simulated the SR-Latch preset live (cross-coupled OR→NOT feedback) with zero crashes

**CP3 — Save, Load & Preset (100):**
- ✅ **Export/Import JSON** (Blob download + `FileReader` import, guarded)
- ✅ **localStorage autosave** on every mutation + restore on boot
- ✅ **Two one-click presets**: Half Adder and SR-Latch
- ✅ **(Optional) Clock Pulse (`⏱ Clock`) component** that oscillates `0 ↔ 1` every simulation tick
- ✅ **(Optional) Live Square-Wave Timing Diagram (`<canvas>`)** plotting the last 64 ticks for Clock, Toggle Input, and LED signals

**Also:** `idSeq` bump after import so newly placed gates can't collide with imported IDs (Q2).

## Judge questions (05_README_QUESTIONS.MD)

### Q1 — Walk me through two ticks of the SR-Latch using your actual variables. What would break if I updated wire values directly instead of using a second buffer?

`stepSimulation()` (script.js) runs in two strict phases:

```js
function stepSimulation() {
  const next = new Map();                 // the second buffer
  gates.forEach(g => {
    const ins = [];
    for (let i = 0; i < SPEC[g.type].ins; i++) {
      const w = wireInto(g.id, i);
      const src = w ? gateById(w.fromId) : null;
      ins.push(src ? src.value : 0);      // READ PREVIOUS TICK'S value
    }
    next.set(g.id, evaluateGate(g.type, ins, g.value)); // compute, don't commit
  });
  next.forEach((v, id) => { const g = gateById(id); if (g) g.value = v; }); // COMMIT
  repaintValues();
}
```

**Two-tick trace of the SR-Latch preset** (S=0, R=0, both LEDs off, so Q=`sN1.value`=0, Qb=`sN2.value`=0):

- **Tick 1** (toggle S→1, then a tick): every gate reads its inputs from the *current* (still-last-tick) `value`s. `sO1` reads S=1 and Qb=0 → OR=1 → buffered `next.sO1=1`. `sN1` reads `sO1`=0 (last tick) → NOT=1 → `next.sN1=1` (=Q). `sO2` reads R=0 and Q=0 → 0 → `sN2`=1. **Commit** all at once: S held, Q=1, Qb=0. Now toggle S back to 0.
- **Tick 2**: `sO1` reads S=0 but its second input `sN2`=1 (Qb, the feedback) → still 1 → `next.sN1=1` (Q stays 1). `sO2` reads R=0 and `sN1`=1 → 1 → `next.sN2=0` (Qb drops). Commit. **Result: Q latched HIGH even though S was released** — that is exactly the memory behavior. If R is now pulsed, the same two-phase update walks Q→0, Qb→1 and holds it.

**What breaks with direct wire updates:** if `evaluateGate` wrote the result straight back into the shared wire/gate state as it went, a feedback loop (Qb feeds back into S's OR) makes the next gate read a *mid-tick* value — and a naive `getOutput()` that recursively resolves "what is this pin now?" would re-enter itself through the loop and hit **Maximum call stack size exceeded**. Worse, evaluation order would matter (topology-dependent races). The second buffer makes the tick **order-independent and recursion-free**: the whole circuit is a pure function of the previous tick, which is the only safe way to simulate stateful feedback.

### Q2 — Delete a gate with 3 wires: what cleans up? After importing JSON and placing a new gate, how is its ID from clashing?

`deleteGate(id)`:
1. **Wires first:** `wires.forEach((w) => { if (w.fromId===id || w.toId===id) wires.delete(w.id); })` — every wire touching the gate (as source *or* destination) is removed, so no dangling reference survives into the next tick.
2. `gates.delete(id)` and `selectedId` cleared if it was the target.
3. `render()` rebuilds both the gate layer and the wire layer from the now-clean maps (so the deleted gate's 3 wire paths vanish from the SVG), then `repaintValues()` re-syncs HIGH/LOW, and `autosave()` persists the pruned board.

**Import ID clashing:** `applySnapshot(data)` rebuilds `gates`/`wires` via `addGate`/`addWire`, which mint new IDs from the module-level `idSeq`. Crucially it then sets `idSeq = data.idSeq + 1` (each snapshot stores its `idSeq`). So any gate you place *after* an import starts at an ID strictly higher than every imported ID — **structurally impossible to collide**. The preset files carry explicit `idSeq` (Half Adder → 100, SR-Latch → 200) so importing either then placing new gates still lands on unused IDs.

## Deploy notes (2 minutes)

Public GitHub repo → Netlify Drop / Vercel import. Submit via SUBMIT.EXE, challenge "5. GateCraft (Lite)", and note in the notes field: double-buffered tick engine, 2 presets (Half Adder + SR-Latch), JSON import/export, localStorage autosave, 6 tick speeds.
