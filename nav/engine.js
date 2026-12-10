/* engine.js - offline road routing for the Pushkaralu Guide.
   Pure JavaScript, no DOM. Works in the browser (window.PGEngine) and Node (module.exports).
   Road data: data/roads.json, built by tools/build_roads.py from OpenStreetMap (ODbL). */
(function (root) {
  'use strict';
  var WALK_MS = 4.5 / 3.6;                       // walking speed, m/s (crowded ghat roads)
  var DRIVE_KMH = [50, 40, 30, 25, 20, 20, 15];  // by road class (city traffic, rough)
  var CLS_NAME = ['trunk', 'primary', 'secondary', 'tertiary', 'minor road', 'residential', 'living street'];
  var MAX_SNAP_M = 1500;                         // beyond this the point is outside offline coverage

  function Engine(data) {
    var q = data.q || 1e6, i, k;
    this.q = q;
    this.bbox = data.bbox;
    var nn = data.nodes.length / 2;
    this.nlat = new Float64Array(nn); this.nlng = new Float64Array(nn);
    for (i = 0; i < nn; i++) { this.nlat[i] = data.nodes[2 * i] / q; this.nlng[i] = data.nodes[2 * i + 1] / q; }
    this.lat0 = (data.bbox[0] + data.bbox[2]) / 2;
    this.kx = Math.cos(this.lat0 * Math.PI / 180) * 111320; this.ky = 110574;
    var E = data.edges, ne = E.length;
    this.eu = new Int32Array(ne); this.ev = new Int32Array(ne);
    this.elen = new Float64Array(ne); this.ecls = new Uint8Array(ne);
    this.eow = new Uint8Array(ne); this.emain = new Uint8Array(ne);
    this.egeo = new Array(ne);   // arrays of [lat,lng] incl. both end nodes
    this.ecum = new Array(ne);   // cumulative metres (scaled to true length)
    var adj = new Array(nn); for (i = 0; i < nn; i++) adj[i] = [];
    for (i = 0; i < ne; i++) {
      var e = E[i], u = e[0], v = e[1];
      this.eu[i] = u; this.ev[i] = v; this.elen[i] = e[2]; this.ecls[i] = e[3]; this.eow[i] = e[4]; this.emain[i] = e[5];
      var pts = [[this.nlat[u], this.nlng[u]]], g = e[6], la = data.nodes[2 * u], lo = data.nodes[2 * u + 1];
      for (k = 0; k < g.length; k += 2) { la += g[k]; lo += g[k + 1]; pts.push([la / q, lo / q]); }
      pts.push([this.nlat[v], this.nlng[v]]);
      var cum = [0], t = 0;
      for (k = 1; k < pts.length; k++) { t += this.dist(pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1]); cum.push(t); }
      var sc = t > 0 ? e[2] / t : 1;
      for (k = 0; k < cum.length; k++) cum[k] *= sc;
      this.egeo[i] = pts; this.ecum[i] = cum;
      adj[u].push(i); if (v !== u) adj[v].push(i);
    }
    this.adj = adj; this.ne = ne; this.nn = nn;
  }
  var P = Engine.prototype;

  P.dist = function (la1, ln1, la2, ln2) {          // metres, equirectangular (fine at city scale)
    var dx = (ln2 - ln1) * this.kx, dy = (la2 - la1) * this.ky; return Math.sqrt(dx * dx + dy * dy);
  };
  P.covers = function (lat, lng, pad) {
    pad = pad || 0.02; var b = this.bbox;
    return lat >= b[0] - pad && lat <= b[2] + pad && lng >= b[1] - pad && lng <= b[3] + pad;
  };

  /* nearest point on the main road network */
  P.snap = function (lat, lng) {
    var best = null, bd = Infinity, kx = this.kx, ky = this.ky, i, k;
    for (i = 0; i < this.ne; i++) {
      if (!this.emain[i]) continue;
      var pts = this.egeo[i];
      for (k = 1; k < pts.length; k++) {
        var ax = (pts[k - 1][1] - lng) * kx, ay = (pts[k - 1][0] - lat) * ky;
        var bx = (pts[k][1] - lng) * kx, by = (pts[k][0] - lat) * ky;
        var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = 0;
        if (L2 > 0) { t = -(ax * dx + ay * dy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t; }
        var px = ax + t * dx, py = ay + t * dy, d = px * px + py * py;
        if (d < bd) { bd = d; best = { e: i, k: k, t: t, px: px, py: py }; }
      }
    }
    if (!best) return null;
    var cum = this.ecum[best.e], seg = cum[best.k] - cum[best.k - 1];
    return {
      e: best.e, off: Math.sqrt(bd),
      lat: lat + best.py / ky, lng: lng + best.px / kx,
      pos: cum[best.k - 1] + best.t * seg                 // metres from edge start (node u)
    };
  };

  function speed(eng, e, mode) { return mode === 'drive' ? DRIVE_KMH[eng.ecls[e]] / 3.6 : WALK_MS; }
  function allowed(eng, e, dir, mode) { return mode !== 'drive' || eng.eow[e] === 0 || dir === 1; }

  /* geometry of part of an edge between two positions (metres from u); returns [[lat,lng],...] */
  P.slice = function (e, a, b) {
    var pts = this.egeo[e], cum = this.ecum[e], out = [], k, rev = b < a, lo = Math.min(a, b), hi = Math.max(a, b);
    out.push(this.at(e, lo));
    for (k = 0; k < pts.length; k++) if (cum[k] > lo + 1e-6 && cum[k] < hi - 1e-6) out.push(pts[k]);
    out.push(this.at(e, hi));
    return rev ? out.reverse() : out;
  };
  P.at = function (e, m) {
    var pts = this.egeo[e], cum = this.ecum[e], k;
    if (m <= 0) return pts[0]; if (m >= cum[cum.length - 1]) return pts[pts.length - 1];
    for (k = 1; k < cum.length; k++) if (cum[k] >= m) {
      var t = (m - cum[k - 1]) / ((cum[k] - cum[k - 1]) || 1);
      return [pts[k - 1][0] + t * (pts[k][0] - pts[k - 1][0]), pts[k - 1][1] + t * (pts[k][1] - pts[k - 1][1])];
    }
    return pts[pts.length - 1];
  };

  /* route(from, to, mode) -> {ok, coords:[[lng,lat]..], km, min, roadKm, accessM, via}  or {ok:false, reason} */
  P.route = function (from, to, mode) {
    mode = mode === 'drive' ? 'drive' : 'walk';
    var s = this.snap(from[0], from[1]), d = this.snap(to[0], to[1]);
    if (!s || !d) return { ok: false, reason: 'nodata' };
    if (s.off > MAX_SNAP_M) return { ok: false, reason: 'start-outside', offM: s.off };
    if (d.off > MAX_SNAP_M) return { ok: false, reason: 'dest-outside', offM: d.off };
    var self = this, INF = 1e18;
    var dist = new Float64Array(this.nn).fill(INF), dm = new Float64Array(this.nn);
    var prevE = new Int32Array(this.nn).fill(-1), prevDir = new Int8Array(this.nn);
    var heap = [];
    function push(c, n) { heap.push([c, n]); var i = heap.length - 1; while (i > 0) { var p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; var t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p; } }
    function pop() { var top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; var i = 0, n = heap.length; for (;;) { var l = 2 * i + 1, r = l + 1, m = i; if (l < n && heap[l][0] < heap[m][0]) m = l; if (r < n && heap[r][0] < heap[m][0]) m = r; if (m === i) break; var t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m; } } return top; }

    var sL = this.elen[s.e], dL = this.elen[d.e], sp = speed(this, s.e, mode), dp = speed(this, d.e, mode);
    // start: from snap point to either end of its edge
    var startOpts = [];
    if (allowed(this, s.e, -1, mode)) startOpts.push([this.eu[s.e], s.pos, -1]);   // towards u
    if (allowed(this, s.e, 1, mode)) startOpts.push([this.ev[s.e], sL - s.pos, 1]); // towards v
    startOpts.forEach(function (o) {
      var c = o[1] / sp; if (c < dist[o[0]]) { dist[o[0]] = c; dm[o[0]] = o[1]; prevE[o[0]] = -2 - s.e; prevDir[o[0]] = o[2]; push(c, o[0]); }
    });
    // goal: from either end of destination edge to the snap point
    var goals = [];
    if (allowed(this, d.e, 1, mode)) goals.push([this.eu[d.e], d.pos, 1]);          // u -> snap (forward)
    if (allowed(this, d.e, -1, mode)) goals.push([this.ev[d.e], dL - d.pos, -1]);   // v -> snap (reverse)
    var best = INF, bestGoal = null;
    // same-edge direct option
    if (s.e === d.e) {
      var dir = d.pos >= s.pos ? 1 : -1;
      if (allowed(this, s.e, dir, mode)) { best = Math.abs(d.pos - s.pos) / sp; bestGoal = { direct: true }; }
    }
    while (heap.length) {
      var top = pop(), c = top[0], n = top[1];
      if (c > dist[n]) continue;
      if (c >= best) break;
      var j;
      for (j = 0; j < goals.length; j++) if (goals[j][0] === n) {
        var tot = c + goals[j][1] / dp; if (tot < best) { best = tot; bestGoal = { node: n, g: goals[j] }; }
      }
      var list = this.adj[n];
      for (j = 0; j < list.length; j++) {
        var e = list[j], fwd = (this.eu[e] === n), other = fwd ? this.ev[e] : this.eu[e];
        var dr = fwd ? 1 : -1;
        if (!allowed(this, e, dr, mode)) {
          if (this.eu[e] === this.ev[e]) { /* loop edge */ } else continue;
        }
        var cc = c + this.elen[e] / speed(this, e, mode);
        if (cc < dist[other]) { dist[other] = cc; dm[other] = dm[n] + this.elen[e]; prevE[other] = e; prevDir[other] = dr; push(cc, other); }
      }
    }
    if (!bestGoal) return { ok: false, reason: 'noroute' };

    // rebuild path
    var line = [[from[0], from[1]], [s.lat, s.lng]], via = {}, roadM = 0, timeS = 0;
    if (bestGoal.direct) {
      line = line.concat(this.slice(s.e, s.pos, d.pos)); roadM = Math.abs(d.pos - s.pos);
      timeS = roadM / sp; via[s.e] = 1;
    } else {
      var segs = [], node = bestGoal.node;
      while (prevE[node] >= 0) {
        var pe = prevE[node], pdr = prevDir[node];
        segs.push({ e: pe, dir: pdr }); node = (pdr === 1 ? this.eu[pe] : this.ev[pe]);
        if (this.eu[pe] === this.ev[pe]) node = this.eu[pe];
      }
      var se = -2 - prevE[node];                           // start edge
      var firstDir = prevDir[node];
      var startNode = node;
      if (firstDir === -1) line = line.concat(this.slice(se, s.pos, 0)), roadM += s.pos;
      else line = line.concat(this.slice(se, s.pos, sL)), roadM += sL - s.pos;
      timeS += (firstDir === -1 ? s.pos : sL - s.pos) / sp; via[se] = 1;
      segs.reverse().forEach(function (sg) {
        var g = self.egeo[sg.e].slice(); if (sg.dir === -1) g.reverse();
        line = line.concat(g.slice(1)); roadM += self.elen[sg.e]; timeS += self.elen[sg.e] / speed(self, sg.e, mode); via[sg.e] = 1;
      });
      var g2 = bestGoal.g, goalPos = d.pos;
      var fromPos = g2[2] === 1 ? 0 : dL;
      line = line.concat(this.slice(d.e, fromPos, goalPos).slice(1));
      roadM += g2[1]; timeS += g2[1] / dp; via[d.e] = 1;
    }
    line.push([d.lat, d.lng]); line.push([to[0], to[1]]);
    var accessM = s.off + d.off;
    timeS += accessM / WALK_MS;
    var names = {}; Object.keys(via).forEach(function (e) { names[CLS_NAME[self.ecls[e]]] = 1; });
    var coords = []; line.forEach(function (p) {
      var l = coords[coords.length - 1];
      if (!l || Math.abs(l[0] - p[1]) > 1e-9 || Math.abs(l[1] - p[0]) > 1e-9) coords.push([p[1], p[0]]);
    });
    return {
      ok: true, mode: mode, coords: coords,
      km: (roadM + accessM) / 1000, roadKm: roadM / 1000, accessM: accessM,
      startOffM: s.off, endOffM: d.off,
      min: Math.max(1, Math.round(timeS / 60)), roadClasses: Object.keys(names)
    };
  };

  /* remaining distance along a route line [[lng,lat]..] from a position; also distance off the line (m) */
  P.progress = function (coords, lat, lng) {
    var best = Infinity, bi = 0, bt = 0, i, kx = this.kx, ky = this.ky;
    for (i = 1; i < coords.length; i++) {
      var ax = (coords[i - 1][0] - lng) * kx, ay = (coords[i - 1][1] - lat) * ky, bx = (coords[i][0] - lng) * kx, by = (coords[i][1] - lat) * ky;
      var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = 0;
      if (L2 > 0) { t = -(ax * dx + ay * dy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t; }
      var px = ax + t * dx, py = ay + t * dy, d = Math.sqrt(px * px + py * py);
      if (d < best) { best = d; bi = i; bt = t; }
    }
    var rem = 0, a = coords[bi - 1], b = coords[bi];
    rem += (1 - bt) * this.dist(a[1], a[0], b[1], b[0]);
    for (i = bi + 1; i < coords.length; i++) rem += this.dist(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]);
    return { offM: best, remainM: rem };
  };

  Engine.WALK_MS = WALK_MS; Engine.MAX_SNAP_M = MAX_SNAP_M;
  root.PGEngine = Engine;
  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
})(typeof window !== 'undefined' ? window : globalThis);
