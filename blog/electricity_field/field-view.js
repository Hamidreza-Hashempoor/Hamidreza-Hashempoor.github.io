/*!
 * field-view.js: canvas renderer and real-time loop for FieldSim.
 * Plain script, exposes window.FieldView.
 *
 *   var view = FieldView.create(host, sim, options);
 *
 * `host` is a positioned element. Two canvases are stacked inside it: a static layer
 * (plates, charges on the plates, field lines; redrawn only on resize) and a dynamic
 * layer (particles, trails, contact flashes). The plate faces sit `inset` px from the
 * left and right edges of the host; their distance is the gap d in pixels.
 */
(function (root) {
  'use strict';

  var DEFAULTS = {
    inset: 7,              // host edge -> plate face [px]
    plateWidth: 4,
    radius: 3.4,           // drawn particle radius [px]; sets A = radius / d
    maxDpr: 2,
    secondsPerUnit: 0.8,   // real seconds per model time unit t0
    maxStepsPerFrame: 40,
    trailSeconds: 1.3,
    trailWidth: 1.6,
    trailAlpha: 0.3,
    lineSpacing: 64,       // field-line spacing [px]
    chevronSpacing: 132,
    lineAlpha: 0.075,
    signAlpha: 0.65,
    plateAlpha: 0.75,
    haloAlpha: 0.12,
    particleAlpha: 0.92,
    flashAlpha: 0.38,
    colors: {
      minus: [46, 116, 196],
      plus: [212, 72, 58],
      neutral: [128, 136, 146],
      line: [96, 108, 120]
    },
    onFrame: null
  };

  var BINS = 5;            // trail alpha bands (one Path2D per band and sign)

  function rgba(c, a) {
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (a < 0 ? 0 : a > 1 ? 1 : a).toFixed(3) + ')';
  }

  function mix(c, d, t) {
    return [Math.round(c[0] + (d[0] - c[0]) * t), Math.round(c[1] + (d[1] - c[1]) * t),
            Math.round(c[2] + (d[2] - c[2]) * t)];
  }

  function create(host, sim, options) {
    var o = {}, k;
    for (k in DEFAULTS) o[k] = DEFAULTS[k];
    for (k in options || {}) if (k !== 'colors') o[k] = options[k];
    o.colors = {};
    for (k in DEFAULTS.colors) o.colors[k] = (options && options.colors && options.colors[k]) || DEFAULTS.colors[k];

    var doc = host.ownerDocument || document;
    var cs = doc.createElement('canvas'), cd = doc.createElement('canvas');
    [cs, cd].forEach(function (c) {
      c.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block;';
      c.setAttribute('aria-hidden', 'true');
      host.appendChild(c);
    });
    var sctx = cs.getContext('2d'), ctx = cd.getContext('2d');

    var dpr = 1, W = 0, Hp = 0, L = 0, R = 0, D = 0;
    var sprites = null;
    var trails = {};       // id -> [{x, y, s, t}] in px, sign, ms
    var fades = {};        // id -> ms when the particle (re)appeared
    var sparks = [], ripples = [];
    var running = false, raf = 0, last = 0, acc = 0, frameNo = 0, nowMs = 0;

    function colorOf(sign) {
      return sign > 0 ? o.colors.plus : sign < 0 ? o.colors.minus : o.colors.neutral;
    }

    function signOf(q) {
      var t = 0.06 * (sim.params.s || 1);
      return q > t ? 1 : q < -t ? -1 : 0;
    }

    /* ---------- sprites: glow + shaded core, one per sign ---------- */
    function makeSprite(rgb) {
      var r = o.radius * dpr, R0 = r * 3.2, size = Math.ceil(2 * R0) + 2, c0 = size / 2;
      var cv = doc.createElement('canvas');
      cv.width = cv.height = size;
      var c = cv.getContext('2d');
      var g = c.createRadialGradient(c0, c0, r * 0.7, c0, c0, R0);
      g.addColorStop(0, rgba(rgb, 0.32));
      g.addColorStop(1, rgba(rgb, 0));
      c.fillStyle = g;
      c.fillRect(0, 0, size, size);
      var core = c.createRadialGradient(c0 - r * 0.35, c0 - r * 0.4, r * 0.1, c0, c0, r);
      core.addColorStop(0, rgba(mix(rgb, [255, 255, 255], 0.6), 1));
      core.addColorStop(0.55, rgba(rgb, 1));
      core.addColorStop(1, rgba(mix(rgb, [20, 24, 30], 0.25), 1));
      c.fillStyle = core;
      c.beginPath();
      c.arc(c0, c0, r, 0, 2 * Math.PI);
      c.fill();
      return { cv: cv, half: size / 2 / dpr };
    }

    function makeSprites() {
      return { '-1': makeSprite(o.colors.minus), '0': makeSprite(o.colors.neutral), '1': makeSprite(o.colors.plus) };
    }

    /* ---------- static layer ---------- */
    function drawStatic() {
      var c = sctx;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, W, Hp);
      var n = Math.max(3, Math.round(Hp / o.lineSpacing)), gap = Hp / n, j, y;

      // field lines: they start on the + charges (right) and end on the - charges (left)
      c.lineWidth = 1;
      c.strokeStyle = rgba(o.colors.line, o.lineAlpha);
      c.beginPath();
      for (j = 0; j < n; j++) {
        y = Math.round((j + 0.5) * gap) + 0.5;
        c.moveTo(L + 18, y);
        c.lineTo(R - 18, y);
      }
      c.stroke();

      // arrowheads: E points from + to -, i.e. to the left
      var span = R - L - 80, m = Math.max(1, Math.round(span / o.chevronSpacing)), stepX = span / m;
      c.lineWidth = 1.2;
      c.strokeStyle = rgba(o.colors.line, o.lineAlpha * 1.7);
      c.beginPath();
      for (j = 0; j < n; j++) {
        y = Math.round((j + 0.5) * gap) + 0.5;
        var shift = (j % 2) * stepX * 0.5;
        for (var i = 0; i < m; i++) {
          var x = L + 40 + (i + 0.25) * stepX + shift;
          if (x > R - 40) continue;
          c.moveTo(x + 4, y - 3.2);
          c.lineTo(x, y);
          c.lineTo(x + 4, y + 3.2);
        }
      }
      c.stroke();

      // plates with a soft halo on the gap side
      var hw = 30, gl = c.createLinearGradient(L, 0, L + hw, 0);
      gl.addColorStop(0, rgba(o.colors.minus, o.haloAlpha));
      gl.addColorStop(1, rgba(o.colors.minus, 0));
      c.fillStyle = gl;
      c.fillRect(L, 0, hw, Hp);
      var gr = c.createLinearGradient(R, 0, R - hw, 0);
      gr.addColorStop(0, rgba(o.colors.plus, o.haloAlpha));
      gr.addColorStop(1, rgba(o.colors.plus, 0));
      c.fillStyle = gr;
      c.fillRect(R - hw, 0, hw, Hp);
      c.fillStyle = rgba(o.colors.minus, o.plateAlpha);
      c.fillRect(L - o.plateWidth, 0, o.plateWidth, Hp);
      c.fillStyle = rgba(o.colors.plus, o.plateAlpha);
      c.fillRect(R, 0, o.plateWidth, Hp);

      // surface charges: one sign at the end of every field line
      c.font = '700 13px "Helvetica Neue", Helvetica, Arial, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      for (j = 0; j < n; j++) {
        y = (j + 0.5) * gap;
        c.fillStyle = rgba(o.colors.minus, o.signAlpha);
        c.fillText('−', L + 9, y);
        c.fillStyle = rgba(o.colors.plus, o.signAlpha);
        c.fillText('+', R - 9, y + 0.5);
      }
    }

    /* ---------- events from the engine ---------- */
    function absorbEvents(ts) {
      var ev = sim.events;
      for (var i = 0; i < ev.length; i++) {
        var e = ev[i];
        if (e.type === 'contact') {
          var px = L + e.x * D, py = e.y * D;
          sparks.push({ kind: 'contact', x: px, y: py, side: e.side, sign: signOf(e.q), t: ts });
          var tr = trails[e.id];
          if (tr) tr.push({ x: px, y: py, s: signOf(e.q - e.dq), t: ts });
        } else if (e.type === 'collision') {
          sparks.push({ kind: 'collision', x: L + e.x * D, y: e.y * D, t: ts });
        } else if (e.type === 'reset') {
          trails[e.id] = [];
          fades[e.id] = ts;
        }
      }
      ev.length = 0;
      if (sparks.length > 120) sparks.splice(0, sparks.length - 120);
    }

    function sampleTrails(ts) {
      var ps = sim.particles, span = o.trailSeconds * 1000;
      frameNo++;
      for (var i = 0; i < ps.length; i++) {
        var p = ps[i], tr = trails[p.id];
        if (!tr) { tr = trails[p.id] = []; if (fades[p.id] == null) fades[p.id] = ts; }
        tr.seen = frameNo;
        var px = L + p.x * D, py = p.y * D, s = signOf(p.q), lastPt = tr[tr.length - 1];
        if (!lastPt || lastPt.s !== s || Math.abs(px - lastPt.x) + Math.abs(py - lastPt.y) > 1.5) {
          tr.push({ x: px, y: py, s: s, t: ts });
        }
        while (tr.length > 2 && ts - tr[0].t > span) tr.shift();
      }
      for (var id in trails) {
        if (trails[id].seen !== frameNo) { delete trails[id]; delete fades[id]; }
      }
    }

    /* ---------- dynamic layer ---------- */
    function draw(ts) {
      var c = ctx, i;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, W, Hp);

      // plate flashes and contact rings
      var keep = [];
      for (i = 0; i < sparks.length; i++) {
        var sp = sparks[i], age = (ts - sp.t) / 1000;
        if (sp.kind === 'contact') {
          if (age > 0.6) continue;
          var kf = age / 0.6, plateX = sp.side < 0 ? L : R, pc = colorOf(sp.side);
          var fg = c.createRadialGradient(plateX, sp.y, 0, plateX, sp.y, 36);
          fg.addColorStop(0, rgba(pc, o.flashAlpha * (1 - kf)));
          fg.addColorStop(1, rgba(pc, 0));
          c.fillStyle = fg;
          c.fillRect(plateX - 36, sp.y - 36, 72, 72);
          c.strokeStyle = rgba(colorOf(sp.sign), 0.55 * (1 - kf) * (1 - kf));
          c.lineWidth = 1.4;
          c.beginPath();
          c.arc(sp.x, sp.y, o.radius + 15 * kf, 0, 2 * Math.PI);
          c.stroke();
        } else {
          if (age > 0.35) continue;
          var kc = age / 0.35;
          c.strokeStyle = rgba(o.colors.neutral, 0.4 * (1 - kc));
          c.lineWidth = 1;
          c.beginPath();
          c.arc(sp.x, sp.y, 2 + 8 * kc, 0, 2 * Math.PI);
          c.stroke();
        }
        keep.push(sp);
      }
      sparks = keep;

      // trails, batched by sign and age band
      var paths = [], span = o.trailSeconds * 1000;
      for (var id in trails) {
        var tr = trails[id];
        for (i = 1; i < tr.length; i++) {
          var a = tr[i - 1], b = tr[i], ag = (ts - b.t) / span;
          if (ag >= 1) continue;
          var bin = Math.min(BINS - 1, Math.max(0, Math.floor(ag * BINS)));
          var idx = (b.s + 1) * BINS + bin;
          var path = paths[idx] || (paths[idx] = new Path2D());
          path.moveTo(a.x, a.y);
          path.lineTo(b.x, b.y);
        }
      }
      c.lineWidth = o.trailWidth;
      c.lineCap = 'round';
      for (i = 0; i < paths.length; i++) {
        if (!paths[i]) continue;
        var sg = Math.floor(i / BINS) - 1, bb = i % BINS;
        c.strokeStyle = rgba(colorOf(sg), o.trailAlpha * Math.pow(1 - (bb + 0.5) / BINS, 1.3));
        c.stroke(paths[i]);
      }

      // particles
      var ps = sim.particles, s0 = sim.params.s || 1;
      for (i = 0; i < ps.length; i++) {
        var p = ps[i], sgn = signOf(p.q), spr = sprites[sgn];
        var mag = Math.min(1, Math.abs(p.q) / s0);
        var fade = fades[p.id] != null ? Math.min(1, (ts - fades[p.id]) / 400) : 1;
        c.globalAlpha = o.particleAlpha * (sgn === 0 ? 0.75 : 0.5 + 0.5 * mag) * fade;
        var x = L + p.x * D, y = p.y * D;
        c.drawImage(spr.cv, x - spr.half, y - spr.half, 2 * spr.half, 2 * spr.half);
      }
      c.globalAlpha = 1;

      // click ripples
      keep = [];
      for (i = 0; i < ripples.length; i++) {
        var rp = ripples[i], ra = (ts - rp.t) / 700;
        if (ra > 1) continue;
        c.strokeStyle = rgba(o.colors.line, 0.55 * (1 - ra));
        c.lineWidth = 1.5;
        c.beginPath();
        c.arc(rp.x, rp.y, 3 + 26 * ra, 0, 2 * Math.PI);
        c.stroke();
        keep.push(rp);
      }
      ripples = keep;
    }

    /* ---------- loop ---------- */
    function frame(ts) {
      raf = 0;
      if (!running) return;
      var dt = last ? (ts - last) / 1000 : 0;
      last = ts;
      nowMs = ts;
      if (dt > 0.25 || dt < 0) dt = 1 / 60;      // hidden tab or long stall: do not catch up
      acc += dt / o.secondsPerUnit;
      var h = sim.params.h, n = 0;
      while (acc >= h && n < o.maxStepsPerFrame) { sim.step(h); acc -= h; n++; }
      if (acc >= h) acc = 0;                     // too slow to keep up: drop the backlog
      absorbEvents(ts);
      sampleTrails(ts);
      draw(ts);
      if (o.onFrame) o.onFrame(view, ts, dt);
      raf = root.requestAnimationFrame(frame);
    }

    function resize(force) {
      var r = host.getBoundingClientRect();
      var w = Math.round(r.width), hgt = Math.round(r.height);
      if (w < 2 || hgt < 2) return false;
      var nd = Math.min(root.devicePixelRatio || 1, o.maxDpr);
      if (!force && w === W && hgt === Hp && nd === dpr) return false;
      var oldD = D, oldDpr = dpr;
      W = w; Hp = hgt; dpr = nd;
      L = o.inset; R = W - o.inset; D = Math.max(1, R - L);
      cs.width = cd.width = Math.round(W * dpr);
      cs.height = cd.height = Math.round(Hp * dpr);
      var A = o.radius / D;
      sim.setParams({ A: A, H: Hp / D });
      for (var i = 0; i < sim.particles.length; i++) {
        var p = sim.particles[i];
        if (oldD && oldD !== D) p.y *= oldD / D;       // keep the height in pixels
        if (p.x < A) p.x = A;
        if (p.x > 1 - A) p.x = 1 - A;
      }
      trails = {};
      if (!sprites || oldDpr !== dpr) sprites = makeSprites();
      drawStatic();
      if (!running) draw(nowMs);
      return true;
    }

    var view = {
      sim: sim,
      options: o,
      start: function () {
        if (running) return;
        running = true;
        last = 0;
        raf = root.requestAnimationFrame(frame);
      },
      stop: function () {
        running = false;
        if (raf) root.cancelAnimationFrame(raf);
        raf = 0;
      },
      isRunning: function () { return running; },
      resize: resize,
      layout: function () { return { W: W, H: Hp, L: L, R: R, D: D, dpr: dpr }; },
      toModel: function (xPx, yPx) { return { x: (xPx - L) / D, y: yPx / D }; },
      toPx: function (p) { return { x: L + p.x * D, y: p.y * D }; },
      ripple: function (xPx, yPx) { ripples.push({ x: xPx, y: yPx, t: nowMs || 0 }); },
      addAt: function (xPx, yPx, extra) {
        var m = view.toModel(xPx, yPx);
        var opt = { x: m.x, y: m.y, q: sim.residualCharge(), clicked: true };
        for (var key in extra || {}) opt[key] = extra[key];
        var p = sim.add(opt);
        view.ripple(xPx, yPx);
        return p;
      },
      clearEffects: function () { trails = {}; fades = {}; sparks = []; ripples = []; },
      redraw: function () { draw(nowMs); }
    };

    resize(true);
    return view;
  }

  root.FieldView = { create: create, DEFAULTS: DEFAULTS };
})(typeof window !== 'undefined' ? window : this);
