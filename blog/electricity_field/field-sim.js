/*!
 * field-sim.js: physics engine for the "charge shuttle" electric-field background.
 * Plain script (no modules), exposes window.FieldSim.
 *
 * Dimensionless model. Plates at X = 0 (negative) and X = 1 (positive).
 *   unit length = plate gap d
 *   unit charge = q_c, the charge a sphere takes from a plate at the reference field E
 *   unit mass   = particle mass m (all particles identical)
 *   unit time   = t0 = sqrt(m d / (q_c E))
 * +Y points down the screen (gravity is +Y).
 *
 *   dV/dt = -s Q x                               uniform field, E points from + to -
 *         + sum_j K Q Q_j (R - R_j)/|R - R_j|^3  Coulomb, K = (pi^2/6) A^2, A = a/d
 *         + K Q^2 [1/(4(1-X)^2) - 1/(4X^2)] x    first image charge in each plate
 *         + G y                                  gravity, G = m g / (q_c E)
 *         - Gamma f(Re0 |V|) V                   Stokes drag x Schiller-Naumann factor
 *
 * Contacts: touching a plate sets Q = -s (left) or +s (right) (sphere-on-plane contact charge)
 * and bounces with restitution ew. Two touching spheres i, j (unit vector n from i to j)
 * end with Q = (Qi + Qj)/2 +/- s n_x and collide with restitution ep.
 * Bottom edge: back to the top with V_y = 0. Top edge: insulating lid.
 */
(function (root) {
  'use strict';

  var PI = Math.PI;
  var K_FACTOR = PI * PI / 6;          // K = (pi^2/6) A^2 follows from q_c

  /* Real system whose dimensionless numbers the background uses. */
  function physicalExample(overrides) {
    var p = {
      a: 50e-6,            // particle radius [m] (hollow metal-coated microsphere)
      rhoP: 400,           // particle density [kg/m^3]
      eta: 1.81e-5,        // air viscosity [Pa s]
      rhoF: 1.20,          // air density [kg/m^3]
      d: 0.05,             // plate gap [m]
      V: 15e3,             // voltage between the plates [V]
      g: 9.81,             // gravity [m/s^2]
      eps0: 8.8541878128e-12
    };
    for (var k in overrides || {}) p[k] = overrides[k];
    var E = p.V / p.d;
    var m = 4 / 3 * PI * Math.pow(p.a, 3) * p.rhoP;
    var qc = 2 * Math.pow(PI, 3) / 3 * p.eps0 * p.a * p.a * E;   // sphere-on-plane contact charge
    var FE = qc * E;
    var t0 = Math.sqrt(m * p.d / FE);
    var tauR = m / (6 * PI * p.eta * p.a);
    return {
      inputs: p, E: E, m: m, qc: qc, FE: FE, weight: m * p.g, t0: t0, tauR: tauR,
      G: m * p.g / FE,
      Gamma: t0 / tauR,
      Re0: 2 * p.a * p.rhoF * (p.d / t0) / p.eta,
      A: p.a / p.d,
      breakdownFraction: E / 3e6
    };
  }

  /* Small seeded PRNG (mulberry32) so runs are reproducible. */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* Cubic Hermite root: time fraction in [0, 1] where x(t) crosses `target`. */
  function hermiteRoot(x0, v0, x1, v1, h, target) {
    var lo = 0, hi = 1, flo = x0 - target;
    for (var k = 0; k < 52; k++) {
      var m = 0.5 * (lo + hi), m2 = m * m, m3 = m2 * m;
      var x = (2 * m3 - 3 * m2 + 1) * x0 + (m3 - 2 * m2 + m) * h * v0 +
              (-2 * m3 + 3 * m2) * x1 + (m3 - m2) * h * v1;
      var fm = x - target;
      if ((fm < 0) === (flo < 0)) { lo = m; flo = fm; } else { hi = m; }
    }
    return 0.5 * (lo + hi);
  }

  function create(options) {
    var ex = physicalExample();
    var P = {
      A: 0.003,            // particle radius / gap
      H: 0.6,              // domain height / gap
      s: 1,                // voltage relative to the reference voltage
      G: ex.G, Gamma: ex.Gamma, Re0: ex.Re0,
      drag: 'sn',          // 'sn' (Schiller-Naumann), 'stokes' or 'none'
      images: true, coulomb: true, collisions: true,
      ew: 0.5,             // restitution, particle-plate and lid
      ep: 0.5,             // restitution, particle-particle
      h: 0.004,            // RK4 step
      recirculate: true,   // bottom edge -> top with V_y = 0
      lid: true,           // insulating top edge
      maxParticles: 60,
      seed: 12345
    };
    for (var k in options || {}) P[k] = options[k];

    var sim = {
      params: P,
      particles: [],
      time: 0,
      events: [],
      rand: mulberry32(P.seed),
      stats: {
        contacts: 0, contactsPlus: 0, contactsMinus: 0,
        deliveredPlus: 0, deliveredMinus: 0,   // charge handed to particles by each plate
        collisions: 0, resets: 0
      }
    };
    var nextId = 1;

    /* ---------- work buffers for RK4 ---------- */
    var cap = 0, B = {};
    var KEYS = ['x0', 'y0', 'u0', 'w0', 'q', 'x1', 'y1', 'u1', 'w1', 'x2', 'y2', 'u2', 'w2',
                'x3', 'y3', 'u3', 'w3', 'ax1', 'ay1', 'ax2', 'ay2', 'ax3', 'ay3', 'ax4', 'ay4',
                'xn', 'yn', 'un', 'wn'];
    function ensure(n) {
      if (n <= cap) return;
      cap = Math.max(n, 2 * cap, 16);
      for (var i = 0; i < KEYS.length; i++) B[KEYS[i]] = new Float64Array(cap);
    }

    /* ---------- forces (acceleration, m = 1) ---------- */
    function accel(n, X, Y, U, W, Q, AX, AY) {
      var s = P.s, G = P.G, Gam = P.Gamma, Re0 = P.Re0, A = P.A;
      var K = K_FACTOR * A * A, minR2 = 4 * A * A, i, j;
      var dragOn = P.drag !== 'none' && Gam > 0, sn = P.drag === 'sn';
      for (i = 0; i < n; i++) {
        var q = Q[i], ax = -s * q, ay = G;
        if (P.images && q !== 0) {
          var xl = X[i] > 0.5 * A ? X[i] : 0.5 * A;
          var xr = 1 - X[i] > 0.5 * A ? 1 - X[i] : 0.5 * A;
          ax += K * q * q * 0.25 * (1 / (xr * xr) - 1 / (xl * xl));
        }
        if (dragOn) {
          var f = 1;
          if (sn) {
            var sp = Math.sqrt(U[i] * U[i] + W[i] * W[i]);
            if (sp > 0) f = 1 + 0.15 * Math.pow(Re0 * sp, 0.687);
          }
          ax -= Gam * f * U[i];
          ay -= Gam * f * W[i];
        }
        AX[i] = ax;
        AY[i] = ay;
      }
      if (P.coulomb && K > 0) {
        for (i = 0; i < n; i++) {
          var qi = Q[i];
          if (qi === 0) continue;
          for (j = i + 1; j < n; j++) {
            var qj = Q[j];
            if (qj === 0) continue;
            var dx = X[i] - X[j], dy = Y[i] - Y[j];
            var r2 = dx * dx + dy * dy;
            if (r2 < minR2) r2 = minR2;            // soft core inside contact distance
            var c = K * qi * qj / (r2 * Math.sqrt(r2));
            AX[i] += c * dx; AY[i] += c * dy;
            AX[j] -= c * dx; AY[j] -= c * dy;
          }
        }
      }
    }

    /* One RK4 trial of length h from the current state (not committed). */
    function trial(h) {
      var ps = sim.particles, n = ps.length, i;
      ensure(n);
      for (i = 0; i < n; i++) {
        var p = ps[i];
        B.x0[i] = p.x; B.y0[i] = p.y; B.u0[i] = p.vx; B.w0[i] = p.vy; B.q[i] = p.q;
      }
      var hh = 0.5 * h;
      accel(n, B.x0, B.y0, B.u0, B.w0, B.q, B.ax1, B.ay1);
      for (i = 0; i < n; i++) {
        B.x1[i] = B.x0[i] + hh * B.u0[i]; B.y1[i] = B.y0[i] + hh * B.w0[i];
        B.u1[i] = B.u0[i] + hh * B.ax1[i]; B.w1[i] = B.w0[i] + hh * B.ay1[i];
      }
      accel(n, B.x1, B.y1, B.u1, B.w1, B.q, B.ax2, B.ay2);
      for (i = 0; i < n; i++) {
        B.x2[i] = B.x0[i] + hh * B.u1[i]; B.y2[i] = B.y0[i] + hh * B.w1[i];
        B.u2[i] = B.u0[i] + hh * B.ax2[i]; B.w2[i] = B.w0[i] + hh * B.ay2[i];
      }
      accel(n, B.x2, B.y2, B.u2, B.w2, B.q, B.ax3, B.ay3);
      for (i = 0; i < n; i++) {
        B.x3[i] = B.x0[i] + h * B.u2[i]; B.y3[i] = B.y0[i] + h * B.w2[i];
        B.u3[i] = B.u0[i] + h * B.ax3[i]; B.w3[i] = B.w0[i] + h * B.ay3[i];
      }
      accel(n, B.x3, B.y3, B.u3, B.w3, B.q, B.ax4, B.ay4);
      var h6 = h / 6;
      for (i = 0; i < n; i++) {
        B.xn[i] = B.x0[i] + h6 * (B.u0[i] + 2 * B.u1[i] + 2 * B.u2[i] + B.u3[i]);
        B.yn[i] = B.y0[i] + h6 * (B.w0[i] + 2 * B.w1[i] + 2 * B.w2[i] + B.w3[i]);
        B.un[i] = B.u0[i] + h6 * (B.ax1[i] + 2 * B.ax2[i] + 2 * B.ax3[i] + B.ax4[i]);
        B.wn[i] = B.w0[i] + h6 * (B.ay1[i] + 2 * B.ay2[i] + 2 * B.ay3[i] + B.ay4[i]);
      }
    }

    function commit() {
      var ps = sim.particles;
      for (var i = 0; i < ps.length; i++) {
        var p = ps[i];
        p.x = B.xn[i]; p.y = B.yn[i]; p.vx = B.un[i]; p.vy = B.wn[i];
      }
    }

    /* Particle i touches a plate: sphere-on-plane contact charge and an inelastic bounce. */
    function wallContact(i, side) {
      var p = sim.particles[i], st = sim.stats;
      var vIn = p.vx;
      p.x = side < 0 ? P.A : 1 - P.A;
      if ((side < 0 && p.vx < 0) || (side > 0 && p.vx > 0)) p.vx = -P.ew * p.vx;
      var qNew = side * P.s;
      var dq = qNew - p.q;
      p.q = qNew;
      if (dq === 0 && Math.abs(vIn) < 1e-9) return;   // resting against the plate: nothing new
      if (side > 0) { st.deliveredPlus += dq; st.contactsPlus++; }
      else { st.deliveredMinus += dq; st.contactsMinus++; }
      st.contacts++;
      sim.events.push({ type: 'contact', side: side, id: p.id, x: p.x, y: p.y,
                        q: qNew, dq: dq, vIn: vIn, t: sim.time });
    }

    /* Touching pairs: inelastic collision and equal charge sharing. */
    function resolvePairs() {
      var ps = sim.particles, n = ps.length, minD = 2 * P.A, minD2 = minD * minD;
      for (var i = 0; i < n; i++) {
        var a = ps[i];
        for (var j = i + 1; j < n; j++) {
          var b = ps[j];
          var dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
          if (d2 >= minD2) continue;
          if (d2 === 0) { dx = 1e-9; dy = 0; d2 = 1e-18; }
          var d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
          var push = 0.5 * (minD - d);
          a.x -= nx * push; a.y -= ny * push;
          b.x += nx * push; b.y += ny * push;
          var vrel = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
          if (vrel < 0) {
            var J = 0.5 * (1 + P.ep) * vrel;
            a.vx += J * nx; a.vy += J * ny;
            b.vx -= J * nx; b.vy -= J * ny;
            sim.stats.collisions++;
            sim.events.push({ type: 'collision', x: 0.5 * (a.x + b.x), y: 0.5 * (a.y + b.y), t: sim.time });
          }
          // Touching conductors: they share the total charge, and the field separates
          // +/- s cos(theta) between them. By mirror symmetry the contact plane of two equal
          // touching spheres is an equipotential, so each half is the sphere-on-a-plate problem.
          var qm = 0.5 * (a.q + b.q), qf = P.s * nx;
          a.q = qm + qf;
          b.q = qm - qf;
        }
      }
    }

    /* Advance by h (default P.h) with plate events located inside the step. */
    function step(h) {
      h = h || P.h;
      var ps = sim.particles, n = ps.length, i, A = P.A;
      if (!n) { sim.time += h; return; }

      // particles pushed into a plate by a pair contact or a spawn: contact now
      for (i = 0; i < n; i++) {
        if (ps[i].x < A - 1e-12) wallContact(i, -1);
        else if (ps[i].x > 1 - A + 1e-12) wallContact(i, 1);
      }

      var remaining = h, guard = 0;
      while (remaining > 1e-14) {
        trial(remaining);
        var best = -1, bestTheta = 2, bestSide = 0;
        for (i = 0; i < n; i++) {
          var x1 = B.xn[i], th, side;
          if (x1 < A) { th = hermiteRoot(B.x0[i], B.u0[i], x1, B.un[i], remaining, A); side = -1; }
          else if (x1 > 1 - A) { th = hermiteRoot(B.x0[i], B.u0[i], x1, B.un[i], remaining, 1 - A); side = 1; }
          else continue;
          if (th < bestTheta) { bestTheta = th; best = i; bestSide = side; }
        }
        if (best < 0 || ++guard > 12) {
          commit();
          sim.time += remaining;
          remaining = 0;
          break;
        }
        var hE = bestTheta * remaining;
        if (hE > 1e-14) { trial(hE); commit(); }
        sim.time += hE;
        remaining -= hE;
        wallContact(best, bestSide);
      }

      if (P.collisions) resolvePairs();

      for (i = 0; i < n; i++) {
        var p = ps[i];
        if (P.lid && p.y < A) {
          p.y = A + (A - p.y);
          if (p.vy < 0) p.vy = -P.ew * p.vy;
        }
        if (P.recirculate && p.y > P.H) {
          p.y = A;
          p.vy = 0;
          sim.stats.resets++;
          sim.events.push({ type: 'reset', id: p.id, t: sim.time });
        }
      }
    }

    /* ---------- public API ---------- */
    sim.step = step;

    sim.setParams = function (o) {
      for (var key in o) P[key] = o[key];
    };

    sim.residualCharge = function () {
      var mag = 0.1 + 0.2 * sim.rand();
      return (sim.rand() < 0.5 ? -1 : 1) * mag * P.s;
    };

    sim.add = function (o) {
      var A = P.A;
      var p = {
        id: nextId++,
        x: Math.min(1 - A, Math.max(A, o.x)),
        y: Math.min(Math.max(A, P.H), Math.max(A, o.y)),
        vx: o.vx || 0, vy: o.vy || 0,
        q: o.q || 0,
        clicked: !!o.clicked,
        born: sim.time
      };
      sim.particles.push(p);
      if (sim.particles.length > P.maxParticles) {
        var idx = -1;
        for (var i = 0; i < sim.particles.length - 1; i++) {
          if (sim.particles[i].clicked) { idx = i; break; }
        }
        sim.particles.splice(idx < 0 ? 0 : idx, 1);
      }
      return p;
    };

    /* Drop a particle in at the top with V = 0 and a small residual charge. */
    sim.drop = function (x) {
      return sim.add({ x: x == null ? 0.06 + 0.88 * sim.rand() : x, y: P.A, q: sim.residualCharge() });
    };

    sim.clear = function () { sim.particles.length = 0; sim.events.length = 0; };

    /* Acceleration of particle i in the current state (used by the validation). */
    sim.accelOf = function (i) {
      var ps = sim.particles, n = ps.length;
      ensure(n);
      for (var j = 0; j < n; j++) {
        var p = ps[j];
        B.x0[j] = p.x; B.y0[j] = p.y; B.u0[j] = p.vx; B.w0[j] = p.vy; B.q[j] = p.q;
      }
      accel(n, B.x0, B.y0, B.u0, B.w0, B.q, B.ax1, B.ay1);
      return { ax: B.ax1[i], ay: B.ay1[i] };
    };

    /* Image-charge potential energy of particle charge q at X (for energy checks). */
    sim.imageEnergy = function (q, X) {
      var K = K_FACTOR * P.A * P.A;
      return -0.25 * K * q * q * (1 / X + 1 / (1 - X));
    };

    sim.totalCharge = function () {
      var s = 0;
      for (var i = 0; i < sim.particles.length; i++) s += sim.particles[i].q;
      return s;
    };

    return sim;
  }

  var api = { create: create, physicalExample: physicalExample, mulberry32: mulberry32, K_FACTOR: K_FACTOR };
  root.FieldSim = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
