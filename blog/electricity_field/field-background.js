/*!
 * field-background.js: the electric-field background of the main page (blog/index.html).
 * Needs field-sim.js and field-view.js, and this markup:
 *   <div id="field-bg" class="field-bg" aria-hidden="true"></div>   (fixed, behind the page)
 *   <div id="field-controls" class="field-controls" hidden> ... #field-toggle ... </div>
 * The on/off choice is stored in localStorage under "hh-field-bg".
 */
(function (root) {
  'use strict';

  var KEY = 'hh-field-bg';
  var doc = root.document;
  var host = doc.getElementById('field-bg');
  var controls = doc.getElementById('field-controls');
  var toggle = doc.getElementById('field-toggle');
  if (!host || !controls || !toggle || !root.FieldSim || !root.FieldView) return;
  var probe = doc.createElement('canvas');
  if (!probe.getContext || !probe.getContext('2d') || typeof root.Path2D !== 'function') return;

  // Clicks inside these never add a particle.
  var EXCLUDE = 'a, button, img, input, textarea, select, label, summary, details, video, iframe, ' +
                '[role="button"], .sidebar, .pub-item, .field-controls';

  var sim = root.FieldSim.create({ seed: (Math.random() * 4294967296) >>> 0 });
  var view = null;
  var on = false, populated = false;

  function readPref() {
    try { return root.localStorage.getItem(KEY); } catch (e) { return null; }
  }

  function writePref(v) {
    try { root.localStorage.setItem(KEY, v); } catch (e) { /* private mode: keep it per page */ }
  }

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

  function label(isOn) {
    var t = isOn ? 'Turn off the electric-field background' : 'Turn on the electric-field background';
    toggle.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    toggle.setAttribute('title', t);
    toggle.setAttribute('aria-label', t);
  }

  function setOn(v, save) {
    on = v;
    label(v);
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
    setOn: function (v) { setOn(!!v, false); }
  };
})(window);
