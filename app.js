(function () {
  'use strict';

  var G = GateCore;
  var CELL = G.GRID.cell;
  var GATE_PX = CELL * G.GRID.gateCells;
  var BOARD_W = G.GRID.cols * CELL;
  var BOARD_H = G.GRID.rows * CELL;
  var STORE_KEY = 'gatecraft.circuit.v1';
  var MAX_IMPORT_BYTES = 1024 * 1024;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  var $ = function (id) { return document.getElementById(id); };
  var board = $('board');
  var statusEl = $('status');

  // ---------- state ----------
  var circuit = loadSaved() || startingCircuit();
  var sim = G.initialState();
  var running = false;
  var timer = 0;
  var tool = null;         // gate type armed for placement, or null for select/move
  var selectedId = null;
  var wiring = null;       // { from, moved, x, y } while a wire is being drawn
  var drag = null;         // { id, offX, offY, startX, startY, moved } while moving a gate
  var pointer = { x: 0, y: 0, inside: false };

  function startingCircuit() {
    return G.deserialize(G.PRESETS['SR Latch']).circuit;
  }
  function loadSaved() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return null;
      var res = G.deserialize(JSON.parse(raw));
      return res.ok ? res.circuit : null;
    } catch (err) {
      return null;
    }
  }
  function persist() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(G.serialize(circuit))); } catch (err) { /* quota or blocked */ }
  }
  function say(msg, kind) {
    statusEl.textContent = msg;
    statusEl.className = kind || '';
  }
  function setCircuit(next) {
    circuit = next;
    persist();
    render();
  }

  // ---------- svg helpers ----------
  function el(tag, attrs, parent) {
    var node = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(node);
    return node;
  }
  function svgPoint(e) {
    var r = board.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (BOARD_W / r.width), y: (e.clientY - r.top) * (BOARD_H / r.height) };
  }
  function clamp(v, lo, hi) { return Math.min(Math.max(v, lo), hi); }

  function inputPinPos(gate, index) {
    var n = G.SPEC[gate.type].inputs;
    var y = n === 1 ? 40 : (index === 0 ? 24 : 56);
    return { x: gate.col * CELL, y: gate.row * CELL + y };
  }
  function outputPinPos(gate) {
    return { x: gate.col * CELL + GATE_PX, y: gate.row * CELL + GATE_PX / 2 };
  }
  function wirePath(a, b) {
    var dx = Math.max(50, Math.abs(b.x - a.x) / 2);
    return 'M' + a.x + ' ' + a.y + ' C' + (a.x + dx) + ' ' + a.y + ' ' + (b.x - dx) + ' ' + b.y + ' ' + b.x + ' ' + b.y;
  }
  function outVal(id) { return sim.out[id] ? 1 : 0; }

  // ---------- render ----------
  var gridLayer = el('g', {}, board);
  var wireLayer = el('g', {}, board);
  var gateLayer = el('g', {}, board);
  var previewLayer = el('g', { 'pointer-events': 'none' }, board);

  (function drawGrid() {
    for (var c = 0; c <= G.GRID.cols; c++) el('line', { x1: c * CELL, y1: 0, x2: c * CELL, y2: BOARD_H, class: 'grid-line' + (c % 4 === 0 ? ' major' : '') }, gridLayer);
    for (var r = 0; r <= G.GRID.rows; r++) el('line', { x1: 0, y1: r * CELL, x2: BOARD_W, y2: r * CELL, class: 'grid-line' + (r % 4 === 0 ? ' major' : '') }, gridLayer);
  })();

  function render() {
    wireLayer.textContent = '';
    gateLayer.textContent = '';
    var byId = {};
    circuit.gates.forEach(function (g) { byId[g.id] = g; });

    circuit.wires.forEach(function (w) {
      var a = outputPinPos(byId[w.from]);
      var b = inputPinPos(byId[w.to], w.pin);
      var group = el('g', { class: 'wire', 'data-wire': w.id }, wireLayer);
      el('path', { d: wirePath(a, b), class: 'wire-line' + (outVal(w.from) ? ' high' : '') }, group);
      var hit = el('path', { d: wirePath(a, b), class: 'wire-hit' }, group);
      el('title', {}, hit).textContent = 'Click to delete this wire';
    });

    circuit.gates.forEach(function (g) {
      var high = outVal(g.id) === 1;
      var group = el('g', {
        class: 'gate ' + g.type + (high ? ' high' : '') + (g.id === selectedId ? ' selected' : ''),
        transform: 'translate(' + g.col * CELL + ' ' + g.row * CELL + ')',
        'data-gate': g.id
      }, gateLayer);
      el('rect', { class: 'gate-body', width: GATE_PX, height: GATE_PX, rx: 8 }, group);

      if (g.type === 'LED') {
        el('circle', { class: 'led-bulb', cx: GATE_PX / 2, cy: GATE_PX / 2 - 2, r: 17 }, group);
      } else if (g.type === 'INPUT') {
        el('text', { class: 'gate-val', x: GATE_PX / 2, y: 42 }, group).textContent = g.on ? '1' : '0';
        el('text', { class: 'gate-type', x: GATE_PX / 2, y: 64 }, group).textContent = 'SWITCH';
      } else {
        el('text', { class: 'gate-type', x: GATE_PX / 2, y: 46 }, group).textContent = g.type;
      }
      if (g.label) el('text', { class: 'gate-label', x: GATE_PX / 2, y: -6 }, group).textContent = g.label;

      // input pins (left); colour = value arriving from the source gate
      for (var i = 0; i < G.SPEC[g.type].inputs; i++) {
        var p = inputPinPos(g, i);
        var pinIndex = i;
        var feed = circuit.wires.find(function (w) { return w.to === g.id && w.pin === pinIndex; });
        var px = p.x - g.col * CELL, py = p.y - g.row * CELL;
        el('circle', { class: 'pin-hit' + (wiring ? ' armed' : ''), cx: px, cy: py, r: 12, 'data-pin': 'in', 'data-gate': g.id, 'data-index': i }, group);
        el('circle', { class: 'pin-dot' + (feed && outVal(feed.from) ? ' high' : ''), cx: px, cy: py, r: 5 }, group);
      }
      // output pin (right)
      if (G.SPEC[g.type].output) {
        el('circle', { class: 'pin-hit', cx: GATE_PX, cy: GATE_PX / 2, r: 12, 'data-pin': 'out', 'data-gate': g.id }, group);
        el('circle', { class: 'pin-dot' + (high ? ' high' : ''), cx: GATE_PX, cy: GATE_PX / 2, r: 5 }, group);
      }
    });

    renderPreview();
    $('tick').textContent = String(sim.tick);
    $('delete').disabled = selectedId === null;
  }

  function placementCell() {
    return {
      col: clamp(Math.floor(pointer.x / CELL), 0, G.GRID.cols - G.GRID.gateCells),
      row: clamp(Math.floor(pointer.y / CELL), 0, G.GRID.rows - G.GRID.gateCells)
    };
  }

  function renderPreview() {
    previewLayer.textContent = '';
    if (wiring) {
      var src = G.findGate(circuit, wiring.from);
      if (src) el('path', { d: wirePath(outputPinPos(src), { x: pointer.x, y: pointer.y }), class: 'wire-preview' }, previewLayer);
    } else if (tool && pointer.inside && !drag) {
      var cell = placementCell();
      el('rect', {
        class: 'ghost' + (G.canPlace(circuit, cell.col, cell.row) ? '' : ' bad'),
        x: cell.col * CELL, y: cell.row * CELL, width: GATE_PX, height: GATE_PX, rx: 8
      }, previewLayer);
    }
  }

  // ---------- actions ----------
  function placeGate(type) {
    var cell = placementCell();
    var res = G.addGate(circuit, type, cell.col, cell.row, type === 'INPUT' ? { on: 0 } : null);
    if (res.error) { say(res.error, 'error'); return; }
    selectedId = res.id;
    setCircuit(res.circuit);
    say('Placed ' + type + '.', 'ok');
  }

  function connect(from, to, pin) {
    var res = G.addWire(circuit, from, to, pin);
    if (res.error) { say(res.error, 'error'); return; }
    setCircuit(res.circuit);
    say('Wire connected.', 'ok');
  }

  function deleteSelected() {
    if (selectedId === null) return;
    var attached = circuit.wires.filter(function (w) { return w.from === selectedId || w.to === selectedId; }).length;
    var id = selectedId;
    selectedId = null;
    setCircuit(G.removeGate(circuit, id));
    say('Deleted gate and ' + attached + ' attached wire' + (attached === 1 ? '' : 's') + '.', 'ok');
  }

  function armTool(type) {
    tool = type;
    wiring = null;
    document.querySelectorAll('#palette button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.type === type)); });
    $('tool-select').setAttribute('aria-pressed', String(type === null));
    board.classList.toggle('placing', type !== null);
    if (type) say('Click the board to place ' + type + '. Esc to stop.');
    renderPreview();
  }

  // ---------- pointer interaction (delegated on the svg) ----------
  board.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    var pt = svgPoint(e);
    pointer.x = pt.x; pointer.y = pt.y; pointer.inside = true;

    var pin = e.target.closest('[data-pin]');
    if (pin) {
      var gateId = Number(pin.dataset.gate);
      if (pin.dataset.pin === 'out') {
        armTool(null); // wiring replaces any armed placement tool
        wiring = { from: gateId, moved: false, x: pt.x, y: pt.y };
        say('Now click (or drop on) an input pin on the left of another gate.');
        render();
      } else if (wiring) {
        connect(wiring.from, gateId, Number(pin.dataset.index));
        wiring = null;
        render();
      }
      e.preventDefault();
      return;
    }

    var wire = e.target.closest('[data-wire]');
    if (wire) {
      setCircuit(G.removeWire(circuit, Number(wire.dataset.wire)));
      say('Wire deleted.', 'ok');
      return;
    }

    var gateEl = e.target.closest('[data-gate]');
    if (gateEl) {
      var id = Number(gateEl.dataset.gate);
      var gate = G.findGate(circuit, id);
      wiring = null;
      selectedId = id;
      drag = { id: id, offX: pt.x - gate.col * CELL, offY: pt.y - gate.row * CELL, startX: pt.x, startY: pt.y, moved: false };
      board.setPointerCapture(e.pointerId);
      render();
      return;
    }

    // empty board
    if (wiring) { wiring = null; say('Wire cancelled.'); render(); return; }
    if (tool) { placeGate(tool); return; }
    selectedId = null;
    render();
  });

  board.addEventListener('pointermove', function (e) {
    var pt = svgPoint(e);
    pointer.x = pt.x; pointer.y = pt.y; pointer.inside = true;

    if (drag) {
      if (!drag.moved && Math.hypot(pt.x - drag.startX, pt.y - drag.startY) > 4) { drag.moved = true; board.classList.add('dragging'); }
      if (drag.moved) {
        var col = clamp(Math.round((pt.x - drag.offX) / CELL), 0, G.GRID.cols - G.GRID.gateCells);
        var row = clamp(Math.round((pt.y - drag.offY) / CELL), 0, G.GRID.rows - G.GRID.gateCells);
        var gate = G.findGate(circuit, drag.id);
        if (gate && (gate.col !== col || gate.row !== row)) {
          var res = G.moveGate(circuit, drag.id, col, row);
          if (!res.error) { circuit = res.circuit; render(); }
        }
      }
      return;
    }
    if (wiring && !wiring.moved && Math.hypot(pt.x - wiring.x, pt.y - wiring.y) > 6) wiring.moved = true;
    if (wiring || tool) renderPreview();
  });

  board.addEventListener('pointerup', function (e) {
    if (drag) {
      var finished = drag;
      drag = null;
      board.classList.remove('dragging');
      if (board.hasPointerCapture(e.pointerId)) board.releasePointerCapture(e.pointerId);
      var gate = G.findGate(circuit, finished.id);
      if (!finished.moved && gate && gate.type === 'INPUT') {
        circuit = G.toggleInput(circuit, gate.id);
        say('Switch is now ' + (G.findGate(circuit, gate.id).on ? '1' : '0') + '. It reaches the gates on the next tick.');
      }
      persist();
      render();
      return;
    }
    if (wiring && wiring.moved) {
      // drag-and-drop style wiring: released over an input pin connects, anywhere else cancels
      var pin = e.target.closest && e.target.closest('[data-pin="in"]');
      if (pin) connect(wiring.from, Number(pin.dataset.gate), Number(pin.dataset.index));
      else say('Wire cancelled.');
      wiring = null;
      render();
    }
  });

  board.addEventListener('pointercancel', function () { drag = null; board.classList.remove('dragging'); render(); });
  board.addEventListener('pointerleave', function () { pointer.inside = false; if (!drag) renderPreview(); });

  document.addEventListener('keydown', function (e) {
    var typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName) && document.activeElement.type !== 'range';
    if (typing) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(); }
    else if (e.key === 'Escape') { wiring = null; armTool(null); render(); say('Cancelled.'); }
  });

  // ---------- palette ----------
  G.TYPES.forEach(function (type) {
    var b = document.createElement('button');
    b.type = 'button';
    b.dataset.type = type;
    b.textContent = type;
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', function () { armTool(tool === type ? null : type); });
    $('palette').appendChild(b);
  });
  $('tool-select').addEventListener('click', function () { armTool(null); });
  $('delete').addEventListener('click', deleteSelected);

  // ---------- simulation controls ----------
  function tickOnce() {
    sim = G.step(circuit, sim);
    render();
  }
  function setRunning(on) {
    running = on;
    clearInterval(timer);
    if (on) timer = setInterval(tickOnce, 1000 / Number($('speed').value));
    $('play').setAttribute('aria-pressed', String(on));
    $('play').textContent = on ? '⏸ Pause' : '▶ Play';
    $('step').disabled = on;
  }
  $('play').addEventListener('click', function () { setRunning(!running); });
  $('step').addEventListener('click', tickOnce);
  $('reset-sim').addEventListener('click', function () { sim = G.initialState(); render(); say('Simulation reset to tick 0.'); });
  $('speed').addEventListener('input', function () {
    $('speed-out').textContent = this.value + ' ticks/s';
    if (running) setRunning(true);
  });

  // ---------- presets, clear ----------
  Object.keys(G.PRESETS).forEach(function (name) {
    var o = document.createElement('option');
    o.value = name; o.textContent = name;
    $('preset').appendChild(o);
  });
  function replaceCircuit(next, message) {
    selectedId = null; wiring = null; drag = null;
    sim = G.initialState();
    setCircuit(next);
    say(message, 'ok');
  }
  $('load-preset').addEventListener('click', function () {
    var name = $('preset').value;
    if (!name) { say('Choose a preset first.', 'error'); return; }
    replaceCircuit(G.deserialize(G.PRESETS[name]).circuit, 'Loaded "' + name + '". Press Play (or Step) to simulate.');
  });
  $('clear').addEventListener('click', function () { replaceCircuit(G.emptyCircuit(), 'Board cleared.'); });

  // ---------- JSON export / import ----------
  $('export').addEventListener('click', function () {
    var blob = new Blob([JSON.stringify(G.serialize(circuit), null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'gatecraft-circuit.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    say('Exported ' + circuit.gates.length + ' gates and ' + circuit.wires.length + ' wires.', 'ok');
  });

  $('import').addEventListener('change', function () {
    var file = this.files && this.files[0];
    this.value = '';
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) { say('That file is too large to be a circuit.', 'error'); return; }
    var reader = new FileReader();
    reader.onerror = function () { say('Could not read that file.', 'error'); };
    reader.onload = function () {
      var data;
      try { data = JSON.parse(String(reader.result)); } catch (err) { say('That file is not valid JSON.', 'error'); return; }
      var res = G.deserialize(data);
      if (!res.ok) { say('Import failed: ' + res.error, 'error'); return; }
      replaceCircuit(res.circuit, 'Imported ' + res.circuit.gates.length + ' gates and ' + res.circuit.wires.length + ' wires.');
    };
    reader.readAsText(file);
  });

  window.addEventListener('beforeunload', function () { clearInterval(timer); });

  // ---------- init ----------
  render();
})();
