/*!
 * validation.js: checks the FieldSim engine against closed-form results.
 * Needs field-sim.js. Exposes window.FieldValidation.run() -> { rows, passed, ms, example }.
 * Every row compares an analytical value with the simulated one.
 */
(function (root) {
  'use strict';

  function now() {
    return (root.performance && root.performance.now) ? root.performance.now() : Date.now();
  }

  /* kind 'rel': |got - expected| / scale (scale defaults to |expected|), tolerance 1e-3.
     kind 'abs': |got - expected|, tolerance given per row. */
  function row(id, name, formula, expected, got, opt) {
    opt = opt || {};
    var kind = opt.kind || 'rel';
    var diff = Math.abs(got - expected);
    var err = kind === 'abs' ? diff : diff / (opt.scale != null ? opt.scale : Math.abs(expected));
    var tol = opt.tol != null ? opt.tol : 1e-3;
    var ok = isFinite(err) && err < tol && opt.valid !== false;
    return { id: id, name: name, formula: formula, expected: expected, got: got,
             err: err, kind: kind, tol: tol, pass: ok, note: opt.note || '' };
  }

  /* A clean single-physics setup: everything off unless switched on. */
  function make(FS, o) {
    var p = { A: 0.003, H: 10, s: 1, G: 0, Gamma: 0, drag: 'none', images: false, coulomb: false,
              collisions: false, recirculate: false, lid: false, ew: 0.5, ep: 0.5, h: 0.004, seed: 7 };
    for (var k in o) p[k] = o[k];
    return FS.create(p);
  }

  function untilContact(sim, side, tMax) {
    while (sim.time < tMax) {
      sim.events.length = 0;
      sim.step();
      for (var i = 0; i < sim.events.length; i++) {
        var e = sim.events[i];
        if (e.type === 'contact' && e.side === side) return e;
      }
    }
    return null;
  }

  function runFor(sim, tau) {
    var n = Math.round(tau / sim.params.h);
    for (var i = 0; i < n; i++) { sim.step(); sim.events.length = 0; }
  }

  function bisect(f, lo, hi) {
    var flo = f(lo);
    for (var k = 0; k < 200; k++) {
      var m = 0.5 * (lo + hi), fm = f(m);
      if ((fm < 0) === (flo < 0)) { lo = m; flo = fm; } else { hi = m; }
    }
    return 0.5 * (lo + hi);
  }

  function snFactor(Re) { return 1 + 0.15 * Math.pow(Re, 0.687); }

  function run() {
    var FS = root.FieldSim;
    var ex = FS.physicalExample();
    var g = ex.Gamma, G = ex.G, Re0 = ex.Re0;
    var A = 0.003, L = 1 - 2 * A;
    var rows = [];
    var start = now();
    var sim, e, p, k;

    /* 1. Vacuum, no gravity: constant acceleration 1 from rest. */
    sim = make(FS, {});
    sim.add({ x: A, y: 1, q: -1 });
    e = untilContact(sim, 1, 20);
    rows.push(row('1a', 'Vacuum: crossing time from rest', 'T=\\sqrt{2L}', Math.sqrt(2 * L), e ? e.t : NaN));
    rows.push(row('1b', 'Vacuum: speed at the + plate', 'v=\\sqrt{2L}', Math.sqrt(2 * L), e ? e.vIn : NaN));

    /* 2. Stokes drag only. */
    sim = make(FS, { drag: 'stokes', Gamma: g });
    sim.add({ x: A, y: 1, q: -1 });
    e = untilContact(sim, 1, 50);
    var Ts = bisect(function (T) { return (T - (1 - Math.exp(-g * T)) / g) / g - L; }, 0.1, 50);
    rows.push(row('2a', 'Stokes drag: crossing time', 'L=\\tfrac{1}{\\Gamma}\\big(T-\\tfrac{1-e^{-\\Gamma T}}{\\Gamma}\\big)',
                  Ts, e ? e.t : NaN));
    rows.push(row('2b', 'Stokes drag: speed at the + plate', 'v=\\tfrac{1}{\\Gamma}(1-e^{-\\Gamma T})',
                  (1 - Math.exp(-g * Ts)) / g, e ? e.vIn : NaN));

    /* 3. Gravity with Stokes drag, no field: settling. */
    sim = make(FS, { s: 0, G: G, drag: 'stokes', Gamma: g, H: 1e6 });
    sim.add({ x: 0.5, y: 0.5, q: 0 });
    runFor(sim, 8);
    p = sim.particles[0];
    var tau = sim.time, ws = G / g;
    rows.push(row('3a', 'Settling under gravity: distance fallen', 'y=\\tfrac{G}{\\Gamma}\\big(\\tau-\\tfrac{1-e^{-\\Gamma\\tau}}{\\Gamma}\\big)',
                  ws * (tau - (1 - Math.exp(-g * tau)) / g), p.y - 0.5));
    rows.push(row('3b', 'Settling under gravity: speed', 'v=\\tfrac{G}{\\Gamma}(1-e^{-\\Gamma\\tau})',
                  ws * (1 - Math.exp(-g * tau)), p.vy, { note: 'terminal G/Γ = ' + ws.toFixed(5) }));

    /* 4. Terminal speeds with the Schiller-Naumann drag (implicit equation). */
    [[1, '4a', 'Drift speed in the field, Schiller–Naumann drag', '\\Gamma f(\\mathrm{Re}_0 w)\\,w=1'],
     [G, '4b', 'Settling speed, Schiller–Naumann drag', '\\Gamma f(\\mathrm{Re}_0 w)\\,w=G']].forEach(function (c) {
      var F = c[0];
      var w = bisect(function (v) { return g * snFactor(Re0 * v) * v - F; }, 0, F / g);
      var s4 = make(FS, { s: 0, G: F, drag: 'sn', Gamma: g, Re0: Re0, H: 1e6 });
      s4.add({ x: 0.5, y: 0.5, q: 0 });
      runFor(s4, 25);
      rows.push(row(c[1], c[2], c[3], w, s4.particles[0].vy, { note: 'Re = ' + (Re0 * w).toFixed(2) }));
    });

    /* 5. Two equal charges repelling: energy conservation. */
    var A5 = 0.01, K5 = FS.K_FACTOR * A5 * A5, R0 = 3 * A5;
    sim = make(FS, { A: A5, s: 0, coulomb: true, H: 100 });
    sim.add({ x: 0.5, y: 50 - R0 / 2, q: 1 });
    sim.add({ x: 0.5, y: 50 + R0 / 2, q: 1 });
    runFor(sim, 3);
    var a = sim.particles[0], b = sim.particles[1];
    var R1 = Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));
    var vrel = Math.sqrt((b.vx - a.vx) * (b.vx - a.vx) + (b.vy - a.vy) * (b.vy - a.vy));
    rows.push(row('5a', 'Coulomb pair: relative speed', 'v^2=4K\\big(\\tfrac{1}{R_0}-\\tfrac{1}{R}\\big)',
                  Math.sqrt(4 * K5 * (1 / R0 - 1 / R1)), vrel, { note: 'R grows from ' + R0 + ' to ' + R1.toFixed(4) }));
    rows.push(row('5b', 'Coulomb pair: total momentum', 'P=0', 0, a.vy + b.vy + a.vx + b.vx, { kind: 'abs', tol: 1e-12 }));

    /* 6. Steady shuttle in vacuum with restitution e. */
    var ew = 0.5;
    sim = make(FS, { ew: ew });
    sim.add({ x: 0.5, y: 1, q: -1 });
    var times = [], dels = [];
    while (times.length < 61 && sim.time < 500) {
      sim.events.length = 0;
      sim.step();
      for (k = 0; k < sim.events.length; k++) {
        e = sim.events[k];
        if (e.type === 'contact' && e.side === 1) { times.push(e.t); dels.push(sim.stats.deliveredPlus); }
      }
    }
    var half = Math.sqrt(2 * L * (1 - ew) / (1 + ew));
    var ok6 = times.length >= 61;
    var halfSim = ok6 ? (times[60] - times[20]) / 80 : NaN;
    var Isim = ok6 ? (dels[60] - dels[20]) / (times[60] - times[20]) : NaN;
    rows.push(row('6a', 'Shuttle: time per crossing', 't=\\sqrt{2L\\,\\tfrac{1-e}{1+e}}', half, halfSim,
                  { note: 'e = ' + ew + ', 40 round trips' }));
    rows.push(row('6b', 'Shuttle: mean current', '\\bar I=\\tfrac{2}{2t}=\\tfrac{1}{t}', 1 / half, Isim,
                  { note: 'charge handed out by the + plate per unit time' }));

    /* 7. Charge conservation in a crowded run with every effect on. */
    sim = make(FS, { A: 0.012, H: 1, G: G, Gamma: g, Re0: Re0, drag: 'sn', images: true, coulomb: true,
                     collisions: true, lid: true, recirculate: true, seed: 2024 });
    for (k = 0; k < 40; k++) sim.add({ x: 0.05 + 0.9 * sim.rand(), y: 0.05 + 0.9 * sim.rand(), q: sim.residualCharge() });
    var q0 = sim.totalCharge();
    runFor(sim, 40);
    var st = sim.stats;
    rows.push(row('7', 'Charge conservation (40 particles, all effects)', '\\textstyle\\sum_i Q_i-Q_{\\text{plates}}=\\text{const}',
                  q0, sim.totalCharge() - st.deliveredPlus - st.deliveredMinus,
                  { kind: 'abs', tol: 1e-9, valid: st.contacts > 0 && st.collisions > 0,
                    note: st.contacts + ' plate contacts, ' + st.collisions + ' collisions' }));

    /* 8. Net force right after contact (field minus image attraction). */
    /* the far plate's image adds K/(4(1-a)^2) ~ 4e-6, kept so the comparison is exact */
    var far = FS.K_FACTOR * A * A / (4 * (1 - A) * (1 - A));
    var lift = 1 - Math.PI * Math.PI / 24 + far;
    sim = make(FS, { images: true });
    sim.add({ x: A, y: 1, q: -1 });
    rows.push(row('8a', 'Lift-off force at the − plate', 'F=1-\\tfrac{\\pi^2}{24}+\\tfrac{K}{4(1-a)^2}', lift, sim.accelOf(0).ax,
                  { note: 'far-plate image term ' + far.toExponential(1) }));
    sim = make(FS, { images: true, s: 1.3 });
    sim.add({ x: 1 - A, y: 1, q: 1.3 });
    rows.push(row('8b', 'Lift-off force at the + plate, voltage × 1.3', 'F=-s^2\\big(1-\\tfrac{\\pi^2}{24}+\\tfrac{K}{4(1-a)^2}\\big)',
                  -1.69 * lift, sim.accelOf(0).ax));

    /* 9. Work-energy balance over most of a crossing, full model. */
    sim = make(FS, { G: G, Gamma: g, Re0: Re0, drag: 'sn', images: true });
    p = sim.add({ x: A, y: 0.2, q: -1 });
    var dragPower = function () {
      var sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
      return sp > 0 ? -g * snFactor(Re0 * sp) * sp * sp : 0;
    };
    var N = 400, h9 = 0.004, P = [dragPower()];
    var x0 = p.x, y0 = p.y, U0 = sim.imageEnergy(-1, x0);
    for (k = 0; k < N; k++) { sim.step(h9); P.push(dragPower()); }
    var Wd = P[0] + P[N];
    for (k = 1; k < N; k++) Wd += (k % 2 ? 4 : 2) * P[k];
    Wd *= h9 / 3;
    var Wf = p.x - x0, Wg = G * (p.y - y0), Wi = U0 - sim.imageEnergy(-1, p.x);
    var dKE = 0.5 * (p.vx * p.vx + p.vy * p.vy);
    rows.push(row('9', 'Work–energy balance over one crossing', '\\Delta\\!\\left(\\tfrac12|V|^2\\right)=W_E+W_g+W_{\\text{img}}+W_{\\text{drag}}',
                  dKE, Wf + Wg + Wi + Wd,
                  { scale: Math.abs(Wf), valid: sim.stats.contacts === 0,
                    note: 'W_E = ' + Wf.toFixed(4) + ', W_drag = ' + Wd.toFixed(4) }));

    /* 10. Convergence order of the integrator. */
    var endState = function (h, n) {
      var s10 = make(FS, { G: G, Gamma: g, Re0: Re0, drag: 'sn', images: true });
      s10.add({ x: 0.1, y: 0.3, vx: 0.2, q: -1 });
      for (var i = 0; i < n; i++) s10.step(h);
      return s10.particles[0];
    };
    var ref = endState(0.05 / 64, 2048);
    var dist = function (q) {
      return Math.sqrt(Math.pow(q.x - ref.x, 2) + Math.pow(q.y - ref.y, 2) +
                       Math.pow(q.vx - ref.vx, 2) + Math.pow(q.vy - ref.vy, 2));
    };
    var e1 = dist(endState(0.05, 32)), e2 = dist(endState(0.025, 64)), e3 = dist(endState(0.0125, 128));
    rows.push(row('10a', 'RK4 order, h = 0.05 → 0.025', 'p=\\log_2\\tfrac{e(h)}{e(h/2)}=4', 4, Math.log(e1 / e2) / Math.LN2,
                  { kind: 'abs', tol: 0.1 }));
    rows.push(row('10b', 'RK4 order, h = 0.025 → 0.0125', 'p=4', 4, Math.log(e2 / e3) / Math.LN2,
                  { kind: 'abs', tol: 0.1, note: 'error at h = 0.004: ≈' + (e3 * Math.pow(0.004 / 0.0125, 4)).toExponential(1) }));

    /* 11. The bottom edge rule: back to the top, V_y = 0, the rest untouched. */
    var mk11 = function (rec) {
      var s11 = make(FS, { H: 1, recirculate: rec, s: 1 });
      s11.add({ x: 0.4, y: 1 - 0.0005, vx: 0.1, vy: 0.5, q: 0.3 });
      s11.step();
      return s11.particles[0];
    };
    var r1 = mk11(true), r0 = mk11(false);
    var dev = Math.abs(r1.x - r0.x) + Math.abs(r1.vx - r0.vx) + Math.abs(r1.q - r0.q) +
              Math.abs(r1.vy) + Math.abs(r1.y - A);
    rows.push(row('11', 'Bottom edge: back to the top, vertical velocity zeroed', 'Y\\to a,\\;V_y\\to 0', 0, dev,
                  { kind: 'abs', tol: 1e-12, valid: r0.y > 1, note: 'horizontal position, velocity and charge unchanged' }));

    /* 12. Two touching spheres in the field, line of centres at 30 degrees to E. */
    var th = Math.PI / 6;
    sim = make(FS, { s: 1 });
    var pa = sim.add({ x: 0.5, y: 0.5, q: 0.6 });
    var pb = sim.add({ x: 0.5 + 1.999 * A * Math.cos(th), y: 0.5 + 1.999 * A * Math.sin(th), q: -1 });
    sim.setParams({ collisions: true });
    sim.step(1e-9);
    var qbar = -0.2, qf = Math.cos(th);
    rows.push(row('12a', 'Spheres touching in the field: left sphere', 'Q_i=\\bar Q+s\\cos\\theta', qbar + qf, pa.q,
                  { note: 'θ = 30°, Q̄ = ' + qbar }));
    rows.push(row('12b', 'Spheres touching in the field: right sphere', 'Q_j=\\bar Q-s\\cos\\theta', qbar - qf, pb.q));

    var passed = rows.every(function (r) { return r.pass; });
    return { rows: rows, passed: passed, ms: now() - start, example: ex };
  }

  root.FieldValidation = { run: run };
})(typeof window !== 'undefined' ? window : this);
