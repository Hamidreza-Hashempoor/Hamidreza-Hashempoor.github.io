/*!
 * field-background.js: the electric-field background of the main page (blog/index.html).
 * Needs field-sim.js and field-view.js, and this markup:
 *   <div id="field-bg" class="field-bg" aria-hidden="true"></div>   (fixed, behind the page)
 *   <div id="field-controls" class="field-controls" hidden>
 *     #field-toggle (on/off), the info link, and #field-knobs with three
 *     .field-knob[role=slider][data-param=g|eta|v] dials plus #field-readout
 *   </div>
 * The on/off choice is stored in localStorage under "hh-field-bg"; the dial settings
 * live in sessionStorage under "hh-field-params" (kept while the tab is open).
 */
(function (root) {
  'use strict';

  var KEY = 'hh-field-bg';
  var PKEY = 'hh-field-params';
  var doc = root.document;
  var host = doc.getElementById('field-bg');
  var controls = doc.getElementById('field-controls');
  var toggle = doc.getElementById('field-toggle');
  if (!host || !controls || !toggle || !root.FieldSim || !root.FieldView) return;
  var probe = doc.createElement('canvas');
  if (!probe.getContext || !probe.getContext('2d') || typeof root.Path2D !== 'function') return;

  // Clicks inside these never add a particle.
  var EXCLUDE = 'a, button, img, input, textarea, select, label, summary, details, video, iframe, ' +
                '[role="button"], [role="slider"], .sidebar, .pub-item, .field-controls';

  var sim = root.FieldSim.create({ seed: (Math.random() * 4294967296) >>> 0 });
  var view = null;
  var on = false, populated = false;

  function readPref() {
    try { return root.localStorage.getItem(KEY); } catch (e) { return null; }
  }

  function writePref(v) {
    try { root.localStorage.setItem(KEY, v); } catch (e) { /* private mode: keep it per page */ }
  }

  /* ---------- physics settings: multiples of the real system's values ---------- */
  var base = root.FieldSim.physicalExample();
  var params = { g: 1, eta: 1, v: 1 };
  try {
    var saved = JSON.parse(root.sessionStorage.getItem(PKEY) || 'null');
    if (saved) for (var key in params) if (typeof saved[key] === 'number' && isFinite(saved[key])) params[key] = saved[key];
  } catch (e) { /* no storage: defaults */ }

  function applyParams() {
    sim.setParams({
      s: params.v,
      G: base.G * params.g,
      drag: params.eta > 0 ? 'sn' : 'none',
      Gamma: base.Gamma * params.eta,
      Re0: params.eta > 0 ? base.Re0 / params.eta : base.Re0
    });
  }

  function saveParams() {
    try { root.sessionStorage.setItem(PKEY, JSON.stringify(params)); } catch (e) { /* ignore */ }
  }

  applyParams();

  /* Particles dropped in with a small residual charge, then run for a while
     so the first frame already shows the zig-zag. */
  function populate() {
    var lay = view.layout();
    var n = Math.max(6, Math.min(24, Math.round(lay.W * lay.H / 75000)));
    var H = sim.params.H;
    for (var i = 0; i < n; i++) {
      sim.add({ x: 0.06 + 0.88 * sim.rand(), y: (0.02 + 0.96 * sim.rand()) * H, q: sim.residualCharge() });
    }
    for (var k = 0; k < 3000; k++) sim.step();      // 12 time units
    sim.events.length = 0;
    populated = true;
  }

  /* ---------- dials ---------- */
  var knobRow = doc.getElementById('field-knobs');
  var readout = doc.getElementById('field-readout');
  var knobs = [];
  var hideTimer = 0;
  // how focus last moved: a Tab key press or a pointer press (capture phase runs first)
  var lastInput = 'pointer';
  doc.addEventListener('keydown', function (e) { if (e.key === 'Tab') lastInput = 'key'; }, true);
  doc.addEventListener('pointerdown', function () { lastInput = 'pointer'; }, true);

  // Physical value shown next to the factor, for the example system.
  var PHYS = {
    g: function (k) { return (base.inputs.g * k).toFixed(1) + ' m/s²'; },
    eta: function (k) { return (base.inputs.eta * 1e6 * k).toFixed(1) + ' µPa·s'; },
    v: function (k) { return (base.inputs.V / 1000 * k).toFixed(1) + ' kV'; }
  };

  function factor(v) { return '× ' + v.toFixed(2); }

  function showReadout(text) {
    if (!readout) return;
    readout.textContent = text;
    readout.classList.add('show');
    clearTimeout(hideTimer);
  }

  function hideReadoutSoon() {
    if (!readout) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(function () {
      // a dial still in use keeps the label, showing its own value
      for (var i = 0; i < knobs.length; i++) {
        if (knobs[i].busy()) { readout.textContent = knobs[i].text(); return; }
      }
      readout.classList.remove('show');
    }, 1200);
  }

  function makeKnob(el) {
    var key = el.getAttribute('data-param');
    var min = +el.getAttribute('aria-valuemin'), max = +el.getAttribute('aria-valuemax');
    var name = el.getAttribute('aria-label');
    var arc = el.querySelector('.knob-value'), dot = el.querySelector('.knob-dot');
    // hover: a mouse is over the dial; kbFocus: focused, and last used from the keyboard
    var step = 0.05, drag = null, hover = false, kbFocus = false, wheelAcc = 0, turnedAt = 0;

    function text() { return name + ' ' + factor(params[key]) + ' · ' + PHYS[key](params[key]); }

    function render() {
      var v = params[key], f = (v - min) / (max - min), th = (135 + 270 * f) * Math.PI / 180;
      arc.style.strokeDasharray = (f * 100).toFixed(2) + ' 100';
      dot.setAttribute('cx', (18 + 14.5 * Math.cos(th)).toFixed(2));
      dot.setAttribute('cy', (18 + 14.5 * Math.sin(th)).toFixed(2));
      el.setAttribute('aria-valuenow', v.toFixed(2));
      el.setAttribute('aria-valuetext', factor(v) + ', ' + PHYS[key](v));
      el.setAttribute('title', name + ' ' + factor(v) + ': press and turn around the dial, scroll, or use the arrow keys; double-click resets');
    }

    function set(v) {
      v = +(Math.round(Math.min(max, Math.max(min, v)) / step) * step).toFixed(2);
      if (v !== params[key]) {
        params[key] = v;
        applyParams();
        saveParams();
      }
      render();
      showReadout(text());
    }

    /* Turning: press anywhere on the dial and move the pointer around its centre.
       The value turns with the pointer's angle (clockwise raises it; the 270° arc
       spans the whole range), so a press on the dot carries the dot along. The
       pointer may leave the dial while turning; farther out gives finer control.
       Near the centre the angle is meaningless, so motion there is ignored. */
    function pointerAngle(e) {
      var dx = e.clientX - drag.cx, dy = e.clientY - drag.cy;
      if (dx * dx + dy * dy < drag.dead * drag.dead) return null;
      return Math.atan2(dy, dx) * 180 / Math.PI;       // screen axes: grows clockwise
    }

    el.addEventListener('pointerdown', function (e) {
      if (!on || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      kbFocus = false;
      if (el.focus) el.focus({ preventScroll: true });
      var r = el.getBoundingClientRect();
      drag = {
        id: e.pointerId, cx: r.left + r.width / 2, cy: r.top + r.height / 2, dead: 0.15 * r.width,
        a: null, v: params[key], x: e.clientX, y: e.clientY, moved: false
      };
      drag.a = pointerAngle(e);
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      el.classList.add('is-active');
      doc.documentElement.classList.add('field-turning');
      showReadout(text());
    });
    el.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3) drag.moved = true;
      var a = pointerAngle(e);
      if (a === null) { drag.a = null; return; }      // at the centre: pick up again outside it
      if (drag.a !== null) {
        var d = a - drag.a;
        if (d > 180) d -= 360; else if (d < -180) d += 360;
        if (Math.abs(d) <= 120) {                       // a bigger step is a jump across the centre
          drag.v = Math.min(max, Math.max(min, drag.v + d * (max - min) / 270));
          set(drag.v);
        }
      }
      drag.a = a;
    });
    function end(e) {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      if (drag.moved) turnedAt = Date.now();
      drag = null;
      el.classList.remove('is-active');
      doc.documentElement.classList.remove('field-turning');
      hideReadoutSoon();
    }
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    el.addEventListener('dblclick', function (e) {
      if (!on) return;
      e.preventDefault();
      if (Date.now() - turnedAt < 700) return;          // two quick turns are not a double-click
      set(1);
      hideReadoutSoon();
    });
    el.addEventListener('wheel', function (e) {
      if (!on) return;
      e.preventDefault();
      wheelAcc += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      var n = 0;
      while (wheelAcc <= -40) { n++; wheelAcc += 40; }
      while (wheelAcc >= 40) { n--; wheelAcc -= 40; }
      if (n) set(params[key] + n * step);
      else showReadout(text());
      hideReadoutSoon();
    }, { passive: false });
    el.addEventListener('keydown', function (e) {
      if (!on) return;
      var v = params[key];
      switch (e.key) {
        case 'ArrowUp': case 'ArrowRight': v += step; break;
        case 'ArrowDown': case 'ArrowLeft': v -= step; break;
        case 'PageUp': v += 5 * step; break;
        case 'PageDown': v -= 5 * step; break;
        case 'Home': v = min; break;
        case 'End': v = max; break;
        default: return;
      }
      e.preventDefault();
      kbFocus = true;
      set(v);
    });
    el.addEventListener('focus', function () {
      kbFocus = lastInput === 'key';
      if (on) { showReadout(text()); hideReadoutSoon(); }
    });
    el.addEventListener('blur', function () { kbFocus = false; hideReadoutSoon(); });
    // mouse only: a touch fires enter on tap but leave only at the next tap elsewhere
    el.addEventListener('pointerenter', function (e) {
      if (e.pointerType !== 'mouse') return;
      hover = true;
      if (on) showReadout(text());
    });
    el.addEventListener('pointerleave', function (e) {
      if (e.pointerType !== 'mouse') return;
      hover = false;
      hideReadoutSoon();
    });

    render();
    return { render: render, set: set, text: text, busy: function () { return !!drag || hover || kbFocus; }, el: el };
  }

  if (knobRow) {
    var els = knobRow.querySelectorAll('.field-knob[data-param]');
    for (var i = 0; i < els.length; i++) {
      if (PHYS[els[i].getAttribute('data-param')]) knobs.push(makeKnob(els[i]));
    }
  }

  function enableKnobs(v) {
    if (!knobRow) return;
    knobRow.setAttribute('aria-disabled', v ? 'false' : 'true');
    for (var i = 0; i < knobs.length; i++) knobs[i].el.setAttribute('tabindex', v ? '0' : '-1');
    if (!v && readout) readout.classList.remove('show');
  }

  /* ---------- on/off ---------- */
  function label(isOn) {
    var t = isOn ? 'Turn off the electric-field background' : 'Turn on the electric-field background';
    toggle.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    toggle.setAttribute('title', t);
    toggle.setAttribute('aria-label', t);
  }

  function setOn(v, save) {
    on = v;
    label(v);
    enableKnobs(v);
    if (v) {
      host.classList.remove('is-off');
      if (!view) view = root.FieldView.create(host, sim, {});
      else view.resize();
      if (!populated) populate();
      view.start();
      host.classList.add('is-live');
    } else {
      if (view) view.stop();
      host.classList.remove('is-live');
      host.classList.add('is-off');
    }
    if (save) writePref(v ? 'on' : 'off');
  }

  toggle.addEventListener('click', function () { setOn(!on, true); });

  doc.addEventListener('click', function (e) {
    if (!on || !view || e.button !== 0 || e.defaultPrevented || e.detail > 1) return;
    var t = e.target;
    if (t && t.nodeType !== 1) t = t.parentElement;
    if (t && t.closest && t.closest(EXCLUDE)) return;
    var sel = root.getSelection ? root.getSelection() : null;
    if (sel && !sel.isCollapsed && String(sel).trim()) return;
    var r = host.getBoundingClientRect();
    var lay = view.layout(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (x <= lay.L || x >= lay.R || y < 0 || y > lay.H) return;   // on or behind a plate
    view.addAt(x, y);
  });

  var pending = 0;
  function onResize() {
    if (pending) return;
    pending = root.requestAnimationFrame(function () {
      pending = 0;
      if (on && view) view.resize();
    });
  }
  if (typeof root.ResizeObserver === 'function') new root.ResizeObserver(onResize).observe(host);
  root.addEventListener('resize', onResize);

  var reduce = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var pref = readPref();
  controls.hidden = false;
  setOn(pref ? pref === 'on' : !reduce, false);

  // Debug handle for tests in the browser console.
  root.__fieldBg = {
    sim: sim,
    view: function () { return view; },
    isOn: function () { return on; },
    count: function () { return sim.particles.length; },
    setOn: function (v) { setOn(!!v, false); },
    params: function () { return { g: params.g, eta: params.eta, v: params.v }; }
  };
})(window);
