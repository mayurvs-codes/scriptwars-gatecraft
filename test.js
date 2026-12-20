// Run: node test.js
const assert = require('assert');
const G = require('./core.js');

// ---- truth tables ----
const table = { AND: [0, 0, 0, 1], OR: [0, 1, 1, 1], XOR: [0, 1, 1, 0], NAND: [1, 1, 1, 0], NOR: [1, 0, 0, 0] };
Object.entries(table).forEach(([type, out]) => {
  [[0, 0], [0, 1], [1, 0], [1, 1]].forEach((inp, i) => assert.strictEqual(G.evaluateGate(type, inp), out[i], type + inp));
});
assert.strictEqual(G.evaluateGate('NOT', [0]), 1);
assert.strictEqual(G.evaluateGate('NOT', [1]), 0);

// ---- placing, moving, overlap ----
let c = G.emptyCircuit();
let r = G.addGate(c, 'AND', 2, 2);
c = r.circuit;
assert.strictEqual(G.addGate(c, 'OR', 3, 3).error !== undefined, true, 'overlap rejected');
assert.strictEqual(G.addGate(c, 'OR', 4, 2).error, undefined, 'adjacent ok');
assert.ok(G.addGate(c, 'OR', 23, 2).error, 'off board rejected');
assert.ok(G.addGate(c, 'BOGUS', 8, 8).error, 'unknown type');

// ---- wiring rules ----
c = G.emptyCircuit();
const sw = G.addGate(c, 'INPUT', 0, 0); c = sw.circuit;
const sw2 = G.addGate(c, 'INPUT', 0, 4); c = sw2.circuit;
const and = G.addGate(c, 'AND', 6, 2); c = and.circuit;
const led = G.addGate(c, 'LED', 12, 2); c = led.circuit;
c = G.addWire(c, sw.id, and.id, 0).circuit;
c = G.addWire(c, sw2.id, and.id, 1).circuit;
c = G.addWire(c, and.id, led.id, 0).circuit;
assert.strictEqual(c.wires.length, 3);
assert.ok(G.addWire(c, led.id, and.id, 0).error, 'LED has no output');
assert.ok(G.addWire(c, sw.id, and.id, 2).error, 'AND has no pin 2');
assert.ok(G.addWire(c, sw.id, sw.id, 0).error, 'INPUT has no input pin');
// a second wire into an occupied pin REPLACES the first
c = G.addWire(c, sw2.id, and.id, 0).circuit;
assert.strictEqual(c.wires.filter((w) => w.to === and.id && w.pin === 0).length, 1);
assert.strictEqual(c.wires.length, 3);

// ---- combinational behaviour through the tick engine (1 tick per gate) ----
c = G.addWire(c, sw.id, and.id, 0).circuit;
c = G.toggleInput(c, sw.id);
c = G.toggleInput(c, sw2.id);
let s = G.initialState();
for (let i = 0; i < 3; i++) s = G.step(c, s);
assert.strictEqual(s.out[led.id], 1, 'AND(1,1) reaches the LED after 3 ticks');
c = G.toggleInput(c, sw2.id);
for (let i = 0; i < 3; i++) s = G.step(c, s);
assert.strictEqual(s.out[led.id], 0);

// ---- deleting a gate removes every attached wire ----
const before = c.wires.length;
const gone = G.removeGate(c, and.id);
assert.strictEqual(gone.gates.some((g) => g.id === and.id), false);
assert.strictEqual(gone.wires.some((w) => w.from === and.id || w.to === and.id), false);
assert.strictEqual(gone.wires.length, before - 3, 'AND had 3 wires attached');
// input circuit object was not mutated
assert.strictEqual(c.wires.length, before);

// ---- SR latch (NOR) over real ticks ----
const sr = G.deserialize(G.PRESETS['SR Latch']).circuit;
const Q = 5, QB = 6;
function run(circuit, state, n) { for (let i = 0; i < n; i++) state = G.step(circuit, state); return state; }
let st = G.initialState();
let latch = G.toggleInput(sr, 1); // S = 1
// Cold start (all outputs 0): the switch itself takes one tick to reach the gates, so the two NORs race.
const trace = [];
for (let i = 0; i < 4; i++) { st = G.step(latch, st); trace.push([st.out[3], st.out[4]]); }
assert.deepStrictEqual(trace, [[1, 1], [0, 0], [1, 0], [1, 0]], 'SR set from cold start: race, then settles to Q=1');
st = run(latch, st, 3);
assert.strictEqual(st.out[Q], 1); assert.strictEqual(st.out[QB], 0);
latch = G.toggleInput(latch, 1); // release S: latch must HOLD
st = run(latch, st, 10);
assert.strictEqual(st.out[Q], 1, 'latch remembers Q=1 with S=R=0');
assert.strictEqual(st.out[QB], 0);
latch = G.toggleInput(latch, 2); // R = 1 resets
st = run(latch, st, 5);
assert.strictEqual(st.out[Q], 0); assert.strictEqual(st.out[QB], 1);
latch = G.toggleInput(latch, 2);
st = run(latch, st, 10);
assert.strictEqual(st.out[Q], 0, 'latch remembers Q=0');

// ---- feedback never overflows the stack, even for a long run ----
let osc = G.deserialize(G.PRESETS['Oscillator']).circuit;
let os = G.initialState();
const seen = [];
for (let i = 0; i < 100000; i++) { os = G.step(osc, os); if (i < 6) seen.push(os.out[1]); }
assert.deepStrictEqual(seen, [1, 0, 1, 0, 1, 0], 'NOT with a self loop toggles every tick');
// step must not mutate the previous state
const s0 = G.initialState();
const s1 = G.step(osc, s0);
assert.deepStrictEqual(s0, { tick: 0, out: {} });
assert.notStrictEqual(s1.out, s0.out);

// ---- clock ----
const clk = G.deserialize(G.PRESETS['Oscillator']).circuit;
let cs = G.initialState(); const wave = [];
for (let i = 0; i < 8; i++) { cs = G.step(clk, cs); wave.push(cs.out[3]); }
assert.deepStrictEqual(wave, [0, 1, 1, 0, 0, 1, 1, 0]);

// ---- half adder ----
const ha = G.deserialize(G.PRESETS['Half Adder']).circuit; // A=1,B=1
let hs = run(ha, G.initialState(), 4);
assert.deepStrictEqual([hs.out[5], hs.out[6]], [0, 1], '1+1 = sum 0 carry 1');

// ---- JSON round trip + validation ----
Object.keys(G.PRESETS).forEach((name) => {
  const res = G.deserialize(G.PRESETS[name]);
  assert.ok(res.ok, name + ': ' + res.error);
  assert.deepStrictEqual(G.serialize(res.circuit), G.PRESETS[name]);
});
const roundTrip = G.deserialize(JSON.parse(JSON.stringify(G.serialize(c))));
assert.ok(roundTrip.ok);
assert.deepStrictEqual(G.serialize(roundTrip.circuit), G.serialize(c));

[
  null, [], { version: 99, gates: [], wires: [] },
  { version: 1, gates: [{ id: 1, type: 'WAT', col: 0, row: 0 }], wires: [] },
  { version: 1, gates: [{ id: 1, type: 'AND', col: 0, row: 0 }, { id: 1, type: 'OR', col: 4, row: 4 }], wires: [] },
  { version: 1, gates: [{ id: 1, type: 'AND', col: 0, row: 0 }, { id: 2, type: 'OR', col: 1, row: 1 }], wires: [] },
  { version: 1, gates: [{ id: 1, type: 'AND', col: 99, row: 0 }], wires: [] },
  { version: 1, gates: [{ id: 1, type: 'AND', col: 0, row: 0 }], wires: [{ id: 2, from: 1, to: 9, pin: 0 }] },
  { version: 1, gates: [{ id: 1, type: 'LED', col: 0, row: 0 }, { id: 2, type: 'AND', col: 4, row: 4 }], wires: [{ id: 3, from: 1, to: 2, pin: 0 }] }
].forEach((bad, i) => assert.strictEqual(G.deserialize(bad).ok, false, 'bad input #' + i + ' accepted'));

// ---- README Q2: ids after import never clash ----
const imported = G.deserialize({
  version: 1, nextId: 1, // lying nextId
  gates: [{ id: 40, type: 'AND', col: 0, row: 0 }, { id: 7, type: 'OR', col: 4, row: 0 }],
  wires: [{ id: 41, from: 40, to: 7, pin: 0 }]
}).circuit;
assert.strictEqual(imported.nextId, 42);
const placed = G.addGate(imported, 'NOT', 10, 10);
assert.strictEqual(placed.id, 42);
assert.ok(!imported.gates.some((g) => g.id === placed.id) && !imported.wires.some((w) => w.id === placed.id));

console.log('gatecraft core: all tests passed');
