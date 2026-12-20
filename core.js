/* GateCraft core: circuit model, double-buffered tick engine, JSON schema, presets. No DOM. */
(function (root) {
  'use strict';

  var GRID = { cols: 24, rows: 13, cell: 40, gateCells: 2 };
  var SCHEMA_VERSION = 1;
  var CLOCK_HALF_PERIOD = 2; // ticks per half cycle
  var MAX_LABEL = 8;

  var SPEC = {
    AND:   { inputs: 2, output: true },
    OR:    { inputs: 2, output: true },
    NOT:   { inputs: 1, output: true },
    XOR:   { inputs: 2, output: true },
    NAND:  { inputs: 2, output: true },
    NOR:   { inputs: 2, output: true },
    INPUT: { inputs: 0, output: true },  // toggle switch
    CLOCK: { inputs: 0, output: true },  // square wave
    LED:   { inputs: 1, output: false }
  };
  var TYPES = Object.keys(SPEC);
  var MAX_ID = 1000000000; // keeps ids far below 2^53 so nextId + 1 can never stop changing

  /** Own-property check: "constructor", "toString" and "__proto__" are NOT gate types. */
  function hasType(type) {
    return typeof type === 'string' && Object.prototype.hasOwnProperty.call(SPEC, type);
  }
  function validId(v) { return Number.isSafeInteger(v) && v >= 1 && v <= MAX_ID; }

  /** Pure truth tables. No recursion, no reading other gates. */
  function evaluateGate(type, inputs) {
    var a = inputs[0] ? 1 : 0, b = inputs[1] ? 1 : 0;
    switch (type) {
      case 'AND': return a & b;
      case 'OR': return a | b;
      case 'NOT': return a ? 0 : 1;
      case 'XOR': return a ^ b;
      case 'NAND': return (a & b) ? 0 : 1;
      case 'NOR': return (a | b) ? 0 : 1;
      case 'LED': return a;
      default: return 0;
    }
  }

  // ---------- circuit (plain data, every edit returns a NEW circuit) ----------
  function emptyCircuit() { return { gates: [], wires: [], nextId: 1 }; }

  function inBounds(col, row) {
    return Number.isInteger(col) && Number.isInteger(row) &&
      col >= 0 && row >= 0 &&
      col <= GRID.cols - GRID.gateCells && row <= GRID.rows - GRID.gateCells;
  }

  function overlaps(a, b) {
    return Math.abs(a.col - b.col) < GRID.gateCells && Math.abs(a.row - b.row) < GRID.gateCells;
  }

  function canPlace(circuit, col, row, ignoreId) {
    if (!inBounds(col, row)) return false;
    var probe = { col: col, row: row };
    return !circuit.gates.some(function (g) { return g.id !== ignoreId && overlaps(g, probe); });
  }

  function findGate(circuit, id) {
    for (var i = 0; i < circuit.gates.length; i++) if (circuit.gates[i].id === id) return circuit.gates[i];
    return null;
  }

  function addGate(circuit, type, col, row, extra) {
    if (!hasType(type)) return { error: 'Unknown gate type: ' + String(type).slice(0, 20) };
    if (!canPlace(circuit, col, row)) return { error: 'That cell is occupied or off the board.' };
    var gate = { id: circuit.nextId, type: type, col: col, row: row };
    if (type === 'INPUT') gate.on = extra && extra.on ? 1 : 0;
    if (extra && typeof extra.label === 'string' && extra.label) gate.label = extra.label.slice(0, MAX_LABEL);
    return {
      circuit: { gates: circuit.gates.concat([gate]), wires: circuit.wires, nextId: circuit.nextId + 1 },
      id: gate.id
    };
  }

  function moveGate(circuit, id, col, row) {
    if (!canPlace(circuit, col, row, id)) return { error: 'Cannot move there.' };
    return {
      circuit: {
        gates: circuit.gates.map(function (g) { return g.id === id ? Object.assign({}, g, { col: col, row: row }) : g; }),
        wires: circuit.wires,
        nextId: circuit.nextId
      }
    };
  }

  /** Removes the gate AND every wire touching it (as source or destination). */
  function removeGate(circuit, id) {
    return {
      gates: circuit.gates.filter(function (g) { return g.id !== id; }),
      wires: circuit.wires.filter(function (w) { return w.from !== id && w.to !== id; }),
      nextId: circuit.nextId
    };
  }

  function removeWire(circuit, wireId) {
    return {
      gates: circuit.gates,
      wires: circuit.wires.filter(function (w) { return w.id !== wireId; }),
      nextId: circuit.nextId
    };
  }

  /** Connect an output pin of `from` to input pin `pin` of `to`. An input pin takes one wire: a new one replaces it. */
  function addWire(circuit, from, to, pin) {
    var src = findGate(circuit, from), dst = findGate(circuit, to);
    if (!src || !dst) return { error: 'Both ends of a wire must be gates.' };
    if (!SPEC[src.type].output) return { error: 'An LED has no output pin.' };
    if (!Number.isInteger(pin) || pin < 0 || pin >= SPEC[dst.type].inputs) return { error: 'That gate has no such input pin.' };
    var kept = circuit.wires.filter(function (w) { return !(w.to === to && w.pin === pin); });
    var wire = { id: circuit.nextId, from: from, to: to, pin: pin };
    return {
      circuit: { gates: circuit.gates, wires: kept.concat([wire]), nextId: circuit.nextId + 1 },
      id: wire.id
    };
  }

  function toggleInput(circuit, id) {
    return {
      gates: circuit.gates.map(function (g) { return g.id === id && g.type === 'INPUT' ? Object.assign({}, g, { on: g.on ? 0 : 1 }) : g; }),
      wires: circuit.wires,
      nextId: circuit.nextId
    };
  }

  // ---------- simulation ----------
  function initialState() { return { tick: 0, out: {} }; }

  /**
   * One tick. DOUBLE BUFFERED: every gate reads `state.out` (the previous tick, never modified)
   * and writes into a brand-new `next` object. Gates therefore cannot see each other's new values,
   * there is no recursion, and feedback loops (SR latch, oscillator) just evolve one tick at a time.
   */
  function step(circuit, state) {
    var prev = state.out;
    var next = {};
    var nextTick = state.tick + 1;

    var inputs = {}; // gateId -> array of input values, taken from the PREVIOUS tick's outputs
    circuit.gates.forEach(function (g) { inputs[g.id] = new Array(SPEC[g.type].inputs).fill(0); });
    circuit.wires.forEach(function (w) {
      if (inputs[w.to]) inputs[w.to][w.pin] = prev[w.from] ? 1 : 0;
    });

    circuit.gates.forEach(function (g) {
      if (g.type === 'INPUT') next[g.id] = g.on ? 1 : 0;
      else if (g.type === 'CLOCK') next[g.id] = Math.floor(nextTick / CLOCK_HALF_PERIOD) % 2;
      else next[g.id] = evaluateGate(g.type, inputs[g.id]);
    });
    return { tick: nextTick, out: next };
  }

  // ---------- JSON ----------
  function serialize(circuit) {
    return {
      version: SCHEMA_VERSION,
      nextId: circuit.nextId,
      gates: circuit.gates.map(function (g) {
        var out = { id: g.id, type: g.type, col: g.col, row: g.row };
        if (g.type === 'INPUT') out.on = g.on ? 1 : 0;
        if (g.label) out.label = g.label;
        return out;
      }),
      wires: circuit.wires.map(function (w) { return { id: w.id, from: w.from, to: w.to, pin: w.pin }; })
    };
  }

  /** Validate untrusted JSON. Returns { ok: true, circuit } or { ok: false, error }. */
  function deserialize(data) {
    function fail(msg) { return { ok: false, error: msg }; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('Not a circuit object.');
    if (data.version !== SCHEMA_VERSION) return fail('Unsupported version: ' + data.version);
    if (!Array.isArray(data.gates) || !Array.isArray(data.wires)) return fail('Missing gates or wires array.');
    if (data.gates.length > 300 || data.wires.length > 600) return fail('Circuit is too large.');

    var ids = new Set();
    var gates = [];
    for (var i = 0; i < data.gates.length; i++) {
      var g = data.gates[i];
      if (!g || !hasType(g.type)) return fail('Gate ' + i + ' has an unknown type.');
      if (!validId(g.id) || ids.has(g.id)) return fail('Gate ' + i + ' has a missing, invalid or duplicate id.');
      if (!inBounds(g.col, g.row)) return fail('Gate ' + g.id + ' is off the board.');
      ids.add(g.id);
      var gate = { id: g.id, type: g.type, col: g.col, row: g.row };
      if (g.type === 'INPUT') gate.on = g.on ? 1 : 0;
      if (typeof g.label === 'string' && g.label) gate.label = g.label.slice(0, MAX_LABEL);
      gates.push(gate);
    }
    for (var a = 0; a < gates.length; a++) {
      for (var b = a + 1; b < gates.length; b++) {
        if (overlaps(gates[a], gates[b])) return fail('Gates ' + gates[a].id + ' and ' + gates[b].id + ' overlap.');
      }
    }

    var wires = [];
    var pinsUsed = new Set();
    var gateById = new Map(); // a Map, never a plain object: wire.from === "constructor" must not find anything
    gates.forEach(function (gt) { gateById.set(gt.id, gt); });
    for (var j = 0; j < data.wires.length; j++) {
      var w = data.wires[j];
      if (!w || !validId(w.id) || ids.has(w.id)) return fail('Wire ' + j + ' has a missing, invalid or duplicate id.');
      if (!validId(w.from) || !validId(w.to)) return fail('Wire ' + w.id + ' must reference gates by numeric id.');
      var src = gateById.get(w.from), dst = gateById.get(w.to);
      if (!src || !dst) return fail('Wire ' + w.id + ' points at a gate that does not exist.');
      if (!SPEC[src.type].output) return fail('Wire ' + w.id + ' starts at an LED.');
      if (!Number.isInteger(w.pin) || w.pin < 0 || w.pin >= SPEC[dst.type].inputs) return fail('Wire ' + w.id + ' uses a missing input pin.');
      var key = w.to + ':' + w.pin;
      if (pinsUsed.has(key)) return fail('Two wires feed the same input pin (' + key + ').');
      pinsUsed.add(key);
      ids.add(w.id);
      wires.push({ id: w.id, from: w.from, to: w.to, pin: w.pin });
    }

    // nextId must be above EVERY imported id, so a gate placed after import can never clash.
    var maxId = 0;
    ids.forEach(function (v) { if (v > maxId) maxId = v; });
    var declared = Number.isSafeInteger(data.nextId) && data.nextId >= 1 && data.nextId <= MAX_ID + 1 ? data.nextId : 1;
    var nextId = Math.max(maxId + 1, declared);
    return { ok: true, circuit: { gates: gates, wires: wires, nextId: nextId } };
  }

  // ---------- presets ----------
  function build(gates, wires) {
    var maxId = 0;
    gates.concat(wires).forEach(function (x) { if (x.id > maxId) maxId = x.id; });
    return { version: SCHEMA_VERSION, nextId: maxId + 1, gates: gates, wires: wires };
  }

  var PRESETS = {
    'SR Latch': build(
      [
        { id: 1, type: 'INPUT', col: 1, row: 2, on: 0, label: 'S' },
        { id: 2, type: 'INPUT', col: 1, row: 8, on: 0, label: 'R' },
        { id: 3, type: 'NOR', col: 8, row: 8 },
        { id: 4, type: 'NOR', col: 8, row: 2 },
        { id: 5, type: 'LED', col: 15, row: 8, label: 'Q' },
        { id: 6, type: 'LED', col: 15, row: 2, label: 'Q-bar' }
      ],
      [
        { id: 7, from: 2, to: 3, pin: 0 },
        { id: 8, from: 4, to: 3, pin: 1 },
        { id: 9, from: 1, to: 4, pin: 0 },
        { id: 10, from: 3, to: 4, pin: 1 },
        { id: 11, from: 3, to: 5, pin: 0 },
        { id: 12, from: 4, to: 6, pin: 0 }
      ]
    ),
    'Half Adder': build(
      [
        { id: 1, type: 'INPUT', col: 1, row: 1, on: 1, label: 'A' },
        { id: 2, type: 'INPUT', col: 1, row: 7, on: 1, label: 'B' },
        { id: 3, type: 'XOR', col: 8, row: 1 },
        { id: 4, type: 'AND', col: 8, row: 7 },
        { id: 5, type: 'LED', col: 15, row: 1, label: 'Sum' },
        { id: 6, type: 'LED', col: 15, row: 7, label: 'Carry' }
      ],
      [
        { id: 7, from: 1, to: 3, pin: 0 },
        { id: 8, from: 2, to: 3, pin: 1 },
        { id: 9, from: 1, to: 4, pin: 0 },
        { id: 10, from: 2, to: 4, pin: 1 },
        { id: 11, from: 3, to: 5, pin: 0 },
        { id: 12, from: 4, to: 6, pin: 0 }
      ]
    ),
    'Oscillator': build(
      [
        { id: 1, type: 'NOT', col: 5, row: 5 },
        { id: 2, type: 'LED', col: 13, row: 5, label: 'Blink' },
        { id: 3, type: 'CLOCK', col: 5, row: 9, label: 'Clk' },
        { id: 4, type: 'LED', col: 13, row: 9, label: 'Clk' }
      ],
      [
        { id: 5, from: 1, to: 1, pin: 0 },
        { id: 6, from: 1, to: 2, pin: 0 },
        { id: 7, from: 3, to: 4, pin: 0 }
      ]
    )
  };

  var api = {
    GRID: GRID, SPEC: SPEC, TYPES: TYPES, PRESETS: PRESETS, SCHEMA_VERSION: SCHEMA_VERSION,
    evaluateGate: evaluateGate, emptyCircuit: emptyCircuit, canPlace: canPlace, findGate: findGate,
    addGate: addGate, moveGate: moveGate, removeGate: removeGate, removeWire: removeWire, addWire: addWire,
    toggleInput: toggleInput, initialState: initialState, step: step, serialize: serialize, deserialize: deserialize
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GateCore = api;
})(typeof self !== 'undefined' ? self : this);
