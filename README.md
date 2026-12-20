# GateCraft (Lite) — Digital Logic Simulator

Script Wars 2026 · Task 05 · Pure vanilla HTML, CSS and JavaScript (SVG rendering). No libraries.

**Live demo:** https://mayurvs-codes.github.io/scriptwars-gatecraft/  

**Screenshots:**

| SR latch holding Q=1 after S returns to 0 | Half-adder preset |
|---|---|
| ![SR latch](docs/sr-latch-held.png) | ![Half adder](docs/half-adder.png) |


## What it does
- **Workspace (checkpoint 1):** a fixed 24×13 grid. Place, drag, wire and delete **AND, OR, NOT, XOR, INPUT (toggle switch) and LED**. Bonus parts: NAND, NOR, CLOCK.
  - Pick a part in the palette, click the board to place it (Esc to stop).
  - Drag from an **output pin** (right side) to an **input pin** (left side), or click output then click input.
  - Click a wire to delete it. Select a gate and press Delete to remove it and all its wires.
  - HIGH (1) is bright green on wires, pins, switches and LEDs. LOW (0) is grey.
- **Tick engine (checkpoint 2):** Play, Pause, Single-Step, Reset and a 1–20 ticks/second speed slider. Feedback circuits (SR latch, oscillator) run without any recursion.
- **Save / load (checkpoint 3):** Export JSON, Import JSON (validated), autosave to `localStorage`, and three one-click presets: **SR Latch**, **Half Adder**, **Oscillator**.

## Files
| File | Role |
|---|---|
| `core.js` | Circuit model (immutable edits), `step()` tick engine, JSON `serialize` / `deserialize`, presets. No DOM. |
| `app.js` | SVG rendering, pointer wiring and dragging, controls, import/export |
| `test.js` | Node tests: truth tables, wiring rules, SR latch, 100,000-tick oscillator, JSON validation. `node test.js` |

## Simulation model
Every gate has a delay of exactly one tick. `step(circuit, state)` in `core.js`:
1. Read **only the previous tick's** outputs (`state.out`, never modified).
2. For each gate, build its input list from the wires that feed it.
3. Compute every gate's new output into a brand-new object `next`.
4. Return `{ tick + 1, out: next }`.

There is no `getOutput()` recursion, so a gate feeding itself, or two gates feeding each other, simply evolves one tick at a time.

## JSON schema
```json
{
  "version": 1,
  "nextId": 13,
  "gates": [ { "id": 1, "type": "INPUT", "col": 1, "row": 2, "on": 0, "label": "S" } ],
  "wires": [ { "id": 7, "from": 2, "to": 3, "pin": 0 } ]
}
```
`type` is one of AND, OR, NOT, XOR, NAND, NOR, INPUT, CLOCK, LED. `col`/`row` are grid cells (a gate is 2×2 cells). `from` is the source gate's output, `to` and `pin` the destination gate and input pin index. Imports are validated: unknown types, duplicate or missing ids, off-board or overlapping gates, wires to missing gates, wires out of an LED, bad pin numbers and two wires into one pin are all rejected with a message.

## Answers to the questions

**Q1. Walk me through two ticks of an SR latch using your actual variables. What breaks if you update wire values directly instead of using a second buffer?**  
The SR Latch preset is two NOR gates: `Q = NOR(R, Q̄)` (gate 3) and `Q̄ = NOR(S, Q)` (gate 4). Inside `step()`, `prev = state.out` and `next = {}`. Take a latch that already holds Q=0, Q̄=1 (`prev[3]=0, prev[4]=1`) with S=1 pressed and R=0 (the switches output 1 and 0):
- **Tick 1:** gate 3 reads `R=prev[2]=0` and `Q̄=prev[4]=1`, so `next[3] = NOR(0,1) = 0`. Gate 4 reads `S=prev[1]=1` and `Q=prev[3]=0`, so `next[4] = NOR(1,0) = 0`. State is Q=0, Q̄=0.
- **Tick 2:** gate 3 reads `R=0` and `prev[4]=0`, so `next[3] = NOR(0,0) = 1`. Gate 4 reads `S=1` and `prev[3]=0`, so `next[4] = NOR(1,0) = 0`. State is Q=1, Q̄=0, and it stays there. (`test.js` also runs the cold-start version, where the switch itself takes a tick to arrive: (1,1), (0,0), (1,0), (1,0).)

If wire values were updated **in place**, gate 4 would see gate 3's *new* value inside the same tick, so the result would depend on the order gates appear in the `gates` array (reordering the array would change the circuit's behaviour). A symmetric start such as S=R=0 from (0,0), which is a genuine race with the double buffer, would silently settle into one arbitrary state. With the second buffer every gate sees the same snapshot, so behaviour is deterministic and independent of gate order.

**Q2. I delete a gate with 3 wires attached. What do you clean up? After importing JSON and placing a new gate, how do you stop id clashes?**  
- **Delete:** `removeGate(circuit, id)` in `core.js` returns a new circuit without that gate **and** without every wire whose `from` or `to` is that gate (`wires.filter(w => w.from !== id && w.to !== id)`). `app.js` then clears `selectedId`, persists to `localStorage`, and `render()` rebuilds the SVG from scratch, so the gate group, the 3 wire paths and their hit areas, and the pin dots all disappear. No dangling wire can reach `step()`, which also only builds inputs from existing gates. The status line reports how many wires were removed.
- **Ids after import:** gates and wires share one counter, `circuit.nextId`, which only ever grows (deleting never reuses an id). `deserialize` sets `nextId = max(every imported gate id, every imported wire id) + 1` (or the file's own `nextId` if that is higher), even if the file's `nextId` is wrong. The next gate placed gets that id. `test.js` imports a file with ids 7, 40, 41 and a bogus `nextId: 1`, and the next gate gets id 42.

## Run locally
Open `index.html`, or serve the folder: `python -m http.server 8000`.
