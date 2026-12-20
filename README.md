# GateCraft

A digital logic simulator built with vanilla HTML, CSS, SVG, and Canvas. Place logic gates on a grid, wire pins together, run a tick-based simulation (including feedback circuits like an SR-Latch), and save or load circuits as JSON.

Live demo: https://yugkartik007.github.io/sw26-gatecraft/

![GateCraft workbench](screenshots/home.png)
![GateCraft simulation running](screenshots/running.png)

Demo video: [Watch on YouTube](https://youtu.be/H3lCa0SQ0a4)

## Features

- **Components (`1`–`9`):** Toggle Input, Clock (`0 <-> 1` every tick), AND, OR, NOT, XOR, NAND, NOR, and LED Output.
- **Workspace & undo:** Click or press `1`–`9` to place `52px` gates on the SVG board (`1200×720`, `1800×1080`, or `2400×1440`), drag gates freely to move them, click or drag from an output pin to any glowing green target input pin to wire (active `HIGH` wires animate with flowing current), click a wire to remove it, press `Delete` to remove a selected gate, or use Undo/Redo (`Ctrl+Z` / `Ctrl+Shift+Z`).
- **Simulation & Truth Table:** Play/Pause (`Space`), Single-Step (`S`), 1–50 Hz tick speeds, live `TICK` counter + `FEEDBACK` badge, 64-tick square-wave timing diagram, and a **Live Truth Table** (`T`) where clicking any row injects those input bits into the circuit.
- **Save, share & presets:** Includes Half Adder, SR-Latch, 3-inverter Oscillator, and Gated Latch presets, shareable `#circuit=...` URLs, PNG & JSON export, JSON import, Clear board, and automatic `localStorage` saving.

## Running locally

Open `index.html` in any browser. No build tools or external libraries.

## How the tick engine & cleanup work (`script.js`)

- **Double-buffered simulation (`stepSimulation`):**
  Instead of recursively calling `getOutput()` (which causes a stack overflow on feedback loops), `stepSimulation()` runs in two steps. First, it loops through every gate, reads its inputs from the *previous* tick's `gate.value`, and stores the new result in a temporary `next` Map. Only after every gate is evaluated does it copy `next` back onto `gate.value`.
  In the SR-Latch preset (`sO1`/`sN1` cross-coupled with `sO2`/`sN2`):
  - **Tick 1 (S=1, R=0):** `sO1` reads `S=1` and `sN2=0` (from last tick) and buffers `1`; `sN1` still sees `sO1=0` from last tick and buffers `1`. Once committed, `sO1` becomes `1`.
  - **Tick 2 (S released to 0):** `sO1` sees `S=0`, but `sN1` has flipped to `0` / `sN2` feeds back `1`, keeping the latch state held without recursion or race conditions.
  Updating wire/gate values directly mid-loop would make the result depend on gate iteration order and break feedback stability.

- **Deleting gates & avoiding ID clashes (`deleteGate` and `applySnapshot`):**
  When `deleteGate(id)` runs, it first loops through `wires` and deletes every wire where `w.fromId === id || w.toId === id`, then removes the gate from `gates`, re-renders both SVG layers, and saves.
  When importing a JSON file, `applySnapshot(data)` rebuilds the gates with fresh IDs and sets `idSeq = data.idSeq + 1` (using the saved `idSeq` from the JSON), so any new gate placed afterward gets a higher ID and never clashes with imported ones.

## How I built it

1. Built the 40px SVG grid, gate placement/dragging, and drag-to-wire pin connections.
2. Implemented the tick-based logic engine (`Toggle`, `Clock`, `AND`, `OR`, `NOT`, `XOR`, `LED`) with Play/Pause, Single-Step, and 1–50 Hz speed control.
3. Added the live 64-tick canvas timing diagram, Half Adder & SR-Latch presets, and JSON export/import with `localStorage` persistence.

## Issues & bugs I ran into

- **Feedback loops causing stack overflows:** Evaluating gate outputs recursively broke as soon as an SR-Latch wired outputs back into inputs. Switched `stepSimulation()` to a double-buffered `next` Map so every gate reads from the previous tick's values.
- **Dangling wires after deleting a gate:** Removing a gate left stale entries in `wires` pointing to a missing node; updated `deleteGate()` to strip connected wires first.
- **ID collisions after JSON import:** Placing a new gate after importing a saved circuit could reuse an existing ID until `applySnapshot()` synced `idSeq` above the imported maximum.
