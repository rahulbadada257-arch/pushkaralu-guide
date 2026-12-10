/* offline-nav.js - map, GPS and offline navigation layer for the Pushkaralu Guide.
   Loaded by index.html after Leaflet and nav/engine.js. Exposes window.PGNav.
   Map data (c) OpenStreetMap contributors, ODbL. */
(function () {
  'use strict';
  var CFG = window.PG_NAV_CONFIG || {};
  var BASE = (function () {
    var s = document.currentScript;
    return s && s.src ? s.src.replace(/nav\/[^\/?#]*([?#].*)?$/, '') : '';
  })();
  var TILE_URL = CFG.tileUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var TILE_ID = CFG.tileId || 'osm';
  var TILE_BBOX = CFG.tileBbox || [16.93, 81.70, 17.07, 81.85];     // [south, west, north, east]
  var TILE_ZOOMS = CFG.tileZooms || [12, 16];
  var MAX_TILES = CFG.maxTiles || 6000;
  var ATTR = CFG.attribution || '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

  var S = {
    eng: null, ghats: null, sel: 0, mode: 'walk', info: null, route: null,
    pos: null, acc: null, map: null, dot: null, ring: null, focus: false,
    navOn: false, watch: null, offCount: 0, err: '', loadErr: '',
    saved: null, dl: { busy: false, msg: '' }, tileErrs: 0, roadsLayer: null
  };
  var hooks = {};

  /* ---------- helpers ---------- */
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtKm(km) { return km < 1 ? Math.round(km * 1000) + ' m' : km.toFixed(km < 10 ? 1 : 0) + ' km'; }
  function fmtMin(m) { return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; }
  function hav(a, b, c, d) {
    var R = 6371000, r = Math.PI / 180, dp = (c - a) * r, dl = (d - b) * r;
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function me() { return hooks.getMe ? hooks.getMe() : { have: false }; }
  function redraw() { if (hooks.draw) hooks.draw(); }
  function fmtDate(ts) { try { return new Date(ts).toLocaleString(); } catch (e) { return ''; } }

  /* ---------- IndexedDB (own database; does not touch the portal's) ---------- */
  var dbp = null;
  function idb() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      if (!('indexedDB' in window)) return rej(new Error('no indexedDB'));
      var r = indexedDB.open('pushkaralu-nav', 1);
      r.onupgradeneeded = function () {
        var d = r.result;
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
        if (!d.objectStoreNames.contains('tiles')) d.createObjectStore('tiles');
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
    return dbp;
  }
  function idbGet(store, key) {
    return idb().then(function (d) {
      return new Promise(function (res, rej) {
        var q = d.transaction(store, 'readonly').objectStore(store).get(key);
        q.onsuccess = function () { res(q.result); }; q.onerror = function () { rej(q.error); };
      });
    });
  }
  function idbPut(store, key, val) {
    return idb().then(function (d) {
      return new Promise(function (res, rej) {
        var tx = d.transaction(store, 'readwrite'); tx.objectStore(store).put(val, key);
        tx.oncomplete = function () { res(); }; tx.onerror = function () { rej(tx.error); }; tx.onabort = function () { rej(tx.error); };
      });
    });
  }

  /* ---------- load GeoJSON ghats + road network ---------- */
  function fetchText(path) {
    return fetch(BASE + path, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(path + ' ' + r.status); return r.text(); });
  }
  function build(geoText, roadText) {
    var gj = JSON.parse(geoText);
    gj.features.forEach(function (f, i) { f.properties._i = i; });
    S.ghats = gj;
    if (roadText) S.eng = new window.PGEngine(JSON.parse(roadText));
  }
  function load() {
    var gt, rt;
    return Promise.all([fetchText('data/godavari_ghats.geojson'), fetchText('data/roads.json')]).then(function (a) {
      gt = a[0]; rt = a[1];
      idbPut('kv', 'geojson', gt).catch(function () {}); idbPut('kv', 'roads', rt).catch(function () {});
      build(gt, rt);
    }).catch(function (e) {            // network/cache miss: fall back to the copy saved on this device
      return Promise.all([idbGet('kv', 'geojson'), idbGet('kv', 'roads')]).then(function (a) {
        if (!a[0] || !a[1]) throw e;
        build(a[0], a[1]);
      });
    }).then(function () {
      return idbGet('kv', 'meta').then(function (m) { S.saved = m || null; }).catch(function () {});
    }).then(function () {
      if (hooks.setGhats && S.ghats) hooks.setGhats(S.ghats.features.map(function (f) { return [f.properties.name, f.geometry.coordinates[1], f.geometry.coordinates[0]]; }));
      redraw();
    }).catch(function (e) { S.loadErr = 'Offline map data could not be loaded (' + (e && e.message || e) + '). Open the app once with internet, then tap Download offline map.'; redraw(); });
  }

  /* ---------- tiles: on-demand tiles cached in IndexedDB ---------- */
  var tileHost = (TILE_URL.match(/^https?:\/\/([^\/]+)/) || [])[1] || '';
  var bulkAllowed = !/(^|\.)tile\.openstreetmap\.org$/i.test(tileHost);
  function tileUrl(z, x, y) { return TILE_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y).replace('{s}', 'a'); }
  function tkey(z, x, y) { return TILE_ID + '/' + z + '/' + x + '/' + y; }
  function showBlob(img, blob) {
    var u = URL.createObjectURL(blob); img.onload = function () { URL.revokeObjectURL(u); }; img.src = u;
  }
  function makeTileLayer() {
    var Cached = L.TileLayer.extend({
      createTile: function (c, done) {
        var img = document.createElement('img'); img.alt = ''; img.setAttribute('role', 'presentation');
        var k = tkey(c.z, c.x, c.y);
        idbGet('tiles', k).catch(function () { return null; }).then(function (blob) {
          if (blob) { showBlob(img, blob); done(null, img); return; }
          if (!navigator.onLine) { done(new Error('offline'), img); return; }
          fetch(tileUrl(c.z, c.x, c.y), { mode: 'cors' }).then(function (r) {
            if (!r.ok) throw new Error('tile ' + r.status); return r.blob();
          }).then(function (b) { idbPut('tiles', k, b).catch(function () {}); showBlob(img, b); done(null, img); })
            .catch(function (e) { done(e, img); });
        });
        return img;
      }
    });
    return new Cached('', { maxZoom: 19, maxNativeZoom: CFG.maxNativeZoom || 19, attribution: ATTR });
  }

  /* ---------- Leaflet layers ---------- */
  var CLS_STYLE = [[5, '#c9a64a'], [4, '#d9b85c'], [3, '#aeb8be'], [2.5, '#b9c2c7'], [2, '#c5cdd2'], [1.6, '#d0d6da'], [1.4, '#d6dbde']];
  function addRoads(map) {
    if (!S.eng || !window.L || map.__pgRoads) return;
    map.__pgRoads = true;
    var eng = S.eng, r = L.canvas({ padding: 0.3 }), byCls = [[], [], [], [], [], [], []], i;
    for (i = 0; i < eng.ne; i++) byCls[eng.ecls[i]].push(eng.egeo[i]);
    // draw minor roads first so major roads sit on top
    for (i = 6; i >= 0; i--) {
      if (!byCls[i].length) continue;
      L.polyline(byCls[i], { renderer: r, color: CLS_STYLE[i][1], weight: CLS_STYLE[i][0], opacity: 0.95, interactive: false, smoothFactor: 1 }).addTo(map);
    }
    var bg = document.getElementById('lmap'); if (bg) bg.style.background = '#eef2ee';
  }
  function addBase(map) {
    S.map = map; S.dot = null; S.ring = null;
    if (!window.L) return;
    var tl = makeTileLayer().addTo(map);
    S.tileErrs = 0;
    tl.on('tileerror', function () { if (++S.tileErrs === 3) addRoads(map); });
    if (!navigator.onLine) addRoads(map);          // offline: draw saved road lines under everything
  }
  function addGhats(map) {
    if (!S.ghats || !window.L) return null;
    L.geoJSON(S.ghats, {
      pointToLayer: function (f, ll) {
        var i = f.properties._i;
        return L.circleMarker(ll, { radius: 11, color: '#fff', weight: 2, fillColor: hooks.ghatColor ? hooks.ghatColor(i) : '#0a6f8c', fillOpacity: 1 });
      },
      onEachFeature: function (f, layer) {
        var i = f.properties._i, lc = f.geometry.coordinates;
        layer.bindPopup('<b>' + esc(f.properties.name) + '</b>' + (hooks.ghatLabel ? '<br>' + esc(hooks.ghatLabel(i)) : '') +
          '<br><a href="#" onclick="PGNav.go(' + i + ');return false">Route here</a> &middot; <a href="https://www.google.com/maps/dir/?api=1&destination=' +
          lc[1] + ',' + lc[0] + '" target="_blank" rel="noopener">Google Maps</a>');
      }
    }).addTo(map);
    return [];               // the portal's own marker loop then has nothing left to draw
  }
  function dot(map) {
    var m = me(), p = S.pos || (m.have ? { lat: m.lat, lng: m.lng } : null);
    S.map = map;
    if (!p) { S.dot = null; S.ring = null; return; }
    if (S.acc) S.ring = L.circle([p.lat, p.lng], { radius: S.acc, color: '#1a73e8', weight: 1, fillColor: '#1a73e8', fillOpacity: 0.12, interactive: false }).addTo(map);
    S.dot = L.circleMarker([p.lat, p.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1 }).addTo(map);
  }
  function decorate(map) {
    S.map = map;
    if (S.focus && S.ghats) {
      var c = S.ghats.features[S.sel].geometry.coordinates; map.setView([c[1], c[0]], 16); S.focus = false;
    }
  }

  /* ---------- GPS ---------- */
  function noteFix(p) {
    S.pos = { lat: p.coords.latitude, lng: p.coords.longitude }; S.acc = p.coords.accuracy || null; S.err = '';
    try { if (S.dot) S.dot.setLatLng([S.pos.lat, S.pos.lng]); if (S.ring && S.acc) { S.ring.setLatLng([S.pos.lat, S.pos.lng]); S.ring.setRadius(S.acc); } } catch (e) {}
    updateInfo();
  }
  function geoErr(e) {
    var c = e && e.code;
    if (!window.isSecureContext) return 'GPS needs a secure (https) page.';
    if (c === 1) return 'Location permission is blocked. In Chrome: tap the lock icon, Site settings, Location, Allow.';
    if (c === 2) return 'GPS position unavailable. Turn on Location (GPS) and try outdoors.';
    if (c === 3) return 'GPS took too long. Move to open sky and tap My location again.';
    return 'Could not read GPS.';
  }
  function locate() {
    if (!navigator.geolocation) { S.err = 'This browser has no GPS support.'; updateInfo(); return; }
    S.err = ''; S.dl.msg = S.dl.busy ? S.dl.msg : ''; updateInfo('Finding your location...');
    navigator.geolocation.getCurrentPosition(function (p) {
      if (hooks.setMe) hooks.setMe(p.coords.latitude, p.coords.longitude);
      noteFix(p); if (hooks.setRT) hooks.setRT(null);
      redraw();
    }, function (e) { S.err = geoErr(e); updateInfo(); }, { enableHighAccuracy: true, timeout: 25000, maximumAge: 0 });
  }

  /* ---------- routing ---------- */
  function destName(la, ln) {
    var f = S.ghats && S.ghats.features.filter(function (x) { return Math.abs(x.geometry.coordinates[1] - la) < 1e-5 && Math.abs(x.geometry.coordinates[0] - ln) < 1e-5; })[0];
    return f ? f.properties.name : '';
  }
  var REASON = {
    'start-outside': 'Your location is outside the downloaded road area.',
    'dest-outside': 'The destination is outside the downloaded road area.',
    'noroute': 'No road connection found in the saved data.',
    'nodata': 'No road data loaded.'
  };
  /* called by the portal's route(); returns {coords,msg} or null (portal then tries online routing / straight line) */
  function routeTo(la, ln, fa, fo, mode) {
    if (!S.eng) { S.info = { ok: false, reason: 'No road data loaded yet.' }; return null; }
    var m = mode === 'driving' || mode === 'drive' ? 'drive' : 'walk';
    var r = S.eng.route([fa, fo], [la, ln], m);
    var di = S.ghats ? S.ghats.features.findIndex(function (x) { return Math.abs(x.geometry.coordinates[1] - la) < 1e-5 && Math.abs(x.geometry.coordinates[0] - ln) < 1e-5; }) : -1;
    if (!r.ok) { S.info = { ok: false, reason: REASON[r.reason] || 'Route failed.' }; S.route = null; return null; }
    S.route = r; S.rem = r.km * 1000; S.arrived = false; S.info = { ok: true, km: r.km, min: r.min, mode: m, dest: di, name: destName(la, ln), access: r.accessM };
    var txt = (m === 'drive' ? 'Drive: ' : 'Walk: ') + fmtKm(r.km) + ' \u00b7 about ' + fmtMin(r.min) + ' \u00b7 route from saved road data' +
      (r.accessM > 150 ? ' (includes about ' + Math.round(r.accessM) + ' m straight-line at the ends, off the mapped roads)' : '');
    return { coords: r.coords, msg: txt };
  }
  function go(i) { S.sel = +i; S.focus = false; start(); }
  function sel(i) { S.sel = +i; S.focus = true; S.info = null; if (hooks.setRT) hooks.setRT(null); redraw(); }
  function setMode(m) { S.mode = m === 'drive' ? 'drive' : 'walk'; S.info = null; updateInfo(); }
  function start() {
    if (!S.ghats) { S.err = 'Ghat data is not loaded yet.'; updateInfo(); return; }
    var c = S.ghats.features[S.sel].geometry.coordinates, m = me();
    if (!m.have) {            // need a GPS fix first
      if (!navigator.geolocation) { S.err = 'This browser has no GPS support.'; updateInfo(); return; }
      updateInfo('Finding your location...');
      navigator.geolocation.getCurrentPosition(function (p) {
        if (hooks.setMe) hooks.setMe(p.coords.latitude, p.coords.longitude); noteFix(p); start();
      }, function (e) { S.err = geoErr(e); updateInfo(); }, { enableHighAccuracy: true, timeout: 25000, maximumAge: 0 });
      return;
    }
    S.navOn = true; S.offCount = 0;
    hooks.route(c[1], c[0], null, null, S.mode === 'drive' ? 'driving' : 'walking');
    watch();
  }
  function stop() {
    S.navOn = false; if (S.watch != null && navigator.geolocation) navigator.geolocation.clearWatch(S.watch);
    S.watch = null; if (hooks.setRT) hooks.setRT(null); redraw();
  }
  function watch() {
    if (S.watch != null || !navigator.geolocation) return;
    S.watch = navigator.geolocation.watchPosition(function (p) {
      if (hooks.setMe) hooks.setMe(p.coords.latitude, p.coords.longitude);
      noteFix(p);
      if (!S.navOn || !S.route || !S.eng) return;
      var pr = S.eng.progress(S.route.coords, p.coords.latitude, p.coords.longitude);
      S.rem = pr.remainM;
      if (pr.remainM < 30) { S.arrived = true; updateInfo(); return; }
      S.arrived = false;
      S.offCount = pr.offM > Math.max(80, (p.coords.accuracy || 0)) ? S.offCount + 1 : 0;
      if (S.offCount >= 2) {          // left the route: recalculate from the current position
        S.offCount = 0;
        var c = S.ghats.features[S.sel].geometry.coordinates;
        hooks.route(c[1], c[0], p.coords.latitude, p.coords.longitude, S.mode === 'drive' ? 'driving' : 'walking');
      } else updateInfo();
    }, function (e) { S.err = geoErr(e); updateInfo(); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
  }

  /* ---------- download offline map ---------- */
  function lon2x(lon, z) { return Math.floor((lon + 180) / 360 * Math.pow(2, z)); }
  function lat2y(lat, z) { var r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z)); }
  function tileList() {
    var out = [], z, zmax = TILE_ZOOMS[1];
    for (;;) {
      out = [];
      for (z = TILE_ZOOMS[0]; z <= zmax; z++) {
        var x0 = lon2x(TILE_BBOX[1], z), x1 = lon2x(TILE_BBOX[3], z), y0 = lat2y(TILE_BBOX[2], z), y1 = lat2y(TILE_BBOX[0], z);
        for (var x = x0; x <= x1; x++) for (var y = y0; y <= y1; y++) out.push([z, x, y]);
      }
      if (out.length <= MAX_TILES || zmax <= TILE_ZOOMS[0]) return { list: out, zmax: zmax };
      zmax--;
    }
  }
  function download() {
    if (S.dl.busy) return;
    if (!navigator.onLine) { S.dl.msg = 'No internet right now. Connect and try again.'; updateInfo(); return; }
    S.dl = { busy: true, msg: 'Saving ghat and road data...' }; updateInfo();
    var gt, rt, meta = { savedAt: Date.now(), roads: false, tiles: 0 };
    Promise.all([fetch(BASE + 'data/godavari_ghats.geojson', { cache: 'reload' }).then(function (r) { if (!r.ok) throw new Error('ghats ' + r.status); return r.text(); }),
                 fetch(BASE + 'data/roads.json', { cache: 'reload' }).then(function (r) { if (!r.ok) throw new Error('roads ' + r.status); return r.text(); })
    ]).then(function (a) {
      gt = a[0]; rt = a[1];
      build(gt, rt); meta.roads = true;
      return idbPut('kv', 'geojson', gt).then(function () { return idbPut('kv', 'roads', rt); });
    }).then(function () {
      if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: 'precache' });
      if (!bulkAllowed) {
        S.dl.msg = 'Road data saved. Map pictures are not bulk-downloaded from the public OpenStreetMap server (its policy forbids it), so offline the map shows saved road lines.';
        return;
      }
      var tl = tileList(), n = tl.list.length, done = 0, i = 0;
      S.dl.msg = 'Saving map tiles 0/' + n; updateInfo();
      function worker() {
        return new Promise(function (res) {
          (function next() {
            if (i >= n) return res();
            var t = tl.list[i++], k = tkey(t[0], t[1], t[2]);
            idbGet('tiles', k).then(function (ex) {
              if (ex) return;
              return fetch(tileUrl(t[0], t[1], t[2]), { mode: 'cors' }).then(function (r) { if (!r.ok) throw 0; return r.blob(); }).then(function (b) { return idbPut('tiles', k, b); });
            }).then(function () { done++; }, function () {}).then(function () {
              if (done % 25 === 0) { S.dl.msg = 'Saving map tiles ' + done + '/' + n; updateInfo(); }
              next();
            });
          })();
        });
      }
      return Promise.all([worker(), worker(), worker(), worker()]).then(function () {
        meta.tiles = done; S.dl.msg = 'Saved ' + done + ' of ' + n + ' map tiles (zoom ' + TILE_ZOOMS[0] + '-' + tl.zmax + ').';
      });
    }).then(function () { return idbPut('kv', 'meta', meta); }).then(function () {
      S.saved = meta; S.dl.busy = false; redraw();
    }).catch(function (e) {
      S.dl.busy = false; S.dl.msg = 'Download failed: ' + (e && e.message || e) + '. Try again with a stable connection.'; updateInfo();
    });
  }

  /* ---------- UI ---------- */
  function infoHTML(extra) {
    var h = [], m = me(), on = navigator.onLine, f = S.ghats && S.ghats.features[S.sel];
    if (f) {
      var c = f.geometry.coordinates, line = '<b>' + esc(f.properties.name) + '</b>';
      if (m.have) line += '<br>Straight-line distance: ' + fmtKm(hav(m.lat, m.lng, c[1], c[0]) / 1000);
      h.push(line);
    }
    if (S.info && S.info.ok && S.info.dest === S.sel) {
      h.push((S.info.mode === 'drive' ? '\ud83d\ude97' : '\ud83d\udeb6') + ' <b>' + fmtKm(S.info.km) + ' \u00b7 about ' + fmtMin(S.info.min) + '</b> by road (estimate)');
    } else if (S.info && !S.info.ok) h.push('<span style="color:var(--r)">Offline road route not available: ' + esc(S.info.reason) + (on ? ' Trying the online route service.' : ' Internet routing is unavailable offline, so only a straight line can be shown.') + '</span>');
    if (S.navOn && S.route) {
      if (S.arrived) h.push('<b>You have arrived.</b>');
      else if (S.rem != null) h.push('Remaining: ' + fmtKm(S.rem / 1000) + ' \u00b7 follow the blue line');
    }
    if (S.acc) h.push('GPS accuracy: \u00b1' + Math.round(S.acc) + ' m (' + (S.acc <= 20 ? 'good' : S.acc <= 60 ? 'fair' : 'weak, move to open sky') + ')');
    else if (!m.have) h.push('GPS: not located yet. Tap My location.');
    if (!on) h.push('Internet routing is unavailable. ' + (S.eng ? 'Using road data saved on this device.' : 'No saved road data on this device yet.'));
    h.push('Offline routing: ' + (S.eng ? (S.saved && S.saved.roads ? 'road data saved ' + esc(fmtDate(S.saved.savedAt)) : 'road data loaded; tap Download offline map to keep it for offline use') : 'not ready'));
    if (S.saved && S.saved.tiles) h.push('Saved map tiles: ' + S.saved.tiles);
    if (S.dl.msg) h.push(esc(S.dl.msg));
    if (S.loadErr) h.push('<span style="color:var(--r)">' + esc(S.loadErr) + '</span>');
    if (S.err) h.push('<span style="color:var(--r)">' + esc(S.err) + '</span>');
    if (extra) h.push(esc(extra));
    return h.join('<div style="height:4px"></div>');
  }
  function updateInfo(extra) { var e = document.getElementById('pgn-info'); if (e) e.innerHTML = infoHTML(extra); }
  function panelHTML() {
    var on = navigator.onLine, opts = '';
    if (S.ghats) S.ghats.features.forEach(function (f, i) { opts += '<option value="' + i + '"' + (i === S.sel ? ' selected' : '') + '>' + (i + 1) + '. ' + esc(f.properties.name) + '</option>'; });
    return '<div class="card" id="pgn"><div class="row"><b>\ud83e\udded Navigate to a ghat</b><span class="pill ' + (on ? 'g' : 'r') + '">' + (on ? 'Online' : 'Offline') + '</span></div>' +
      '<select aria-label="Choose a ghat" onchange="PGNav.sel(this.value)" style="margin:8px 0">' + (opts || '<option>Loading ghats...</option>') + '</select>' +
      '<select aria-label="Travel mode" onchange="PGNav.setMode(this.value)" style="margin-bottom:8px"><option value="walk"' + (S.mode === 'walk' ? ' selected' : '') + '>\ud83d\udeb6 Walk</option><option value="drive"' + (S.mode === 'drive' ? ' selected' : '') + '>\ud83d\ude97 Drive</option></select>' +
      '<div class="chips"><button class="chip" onclick="PGNav.locate()">\ud83d\udccd My location</button>' +
      (S.navOn ? '<button class="chip on" onclick="PGNav.stop()">\u25a0 Stop</button>' : '<button class="chip on" onclick="PGNav.start()">\u25b6 Start navigation</button>') +
      '<button class="chip" ' + (S.dl.busy ? 'disabled' : '') + ' onclick="PGNav.download()">\u2b07 Download offline map</button></div>' +
      '<div class="note" id="pgn-info">' + infoHTML() + '</div></div>';
  }

  window.PGNav = {
    hooks: hooks, ready: function () { return !!S.eng; }, hasGhats: function () { return !!S.ghats; },
    addBase: addBase, addGhats: addGhats, dot: dot, decorate: decorate, noteFix: noteFix,
    routeTo: routeTo, panelHTML: panelHTML, locate: locate, start: start, stop: stop, go: go, sel: sel,
    setMode: setMode, download: download, load: load, state: S
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(load, 0); });
  else setTimeout(load, 0);
})();
