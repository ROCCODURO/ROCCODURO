/* ROCCODURO – moteur : estimation d'autorisation, graphe, itinéraire, consignes.
   Fonctions pures, utilisables dans le navigateur (window.Core) et dans Node (tests). */
(function (root) {
  'use strict';

  // ---------- Géométrie ----------
  const R = 6371000, RAD = Math.PI / 180;
  function dist(aLat, aLon, bLat, bLon) {
    const dLat = (bLat - aLat) * RAD, dLon = (bLon - aLon) * RAD;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function bearing(aLat, aLon, bLat, bLon) {
    const y = Math.sin((bLon - aLon) * RAD) * Math.cos(bLat * RAD);
    const x = Math.cos(aLat * RAD) * Math.sin(bLat * RAD) - Math.sin(aLat * RAD) * Math.cos(bLat * RAD) * Math.cos((bLon - aLon) * RAD);
    return (Math.atan2(y, x) / RAD + 360) % 360;
  }

  // ---------- Estimation « moto autorisée ? » ----------
  const ROADS = new Set(['primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link',
    'unclassified', 'residential', 'living_street', 'road', 'service']);
  const BIG_ROADS = new Set(['primary', 'primary_link', 'secondary', 'secondary_link']);
  const YES = new Set(['yes', 'permissive', 'designated', 'official']);
  const NO = new Set(['no', 'private', 'agricultural', 'forestry', 'agricultural;forestry', 'forestry;agricultural',
    'delivery', 'emergency', 'military', 'use_sidepath']);
  const PARTIAL = new Set(['destination', 'customers', 'permit']);
  const UNPAVED = /^(unpaved|gravel|fine_gravel|compacted|dirt|earth|ground|grass|mud|sand|pebblestone|rock|woodchips)$/;

  function assess(tags) {
    const hw = tags.highway || '';
    const reasons = [];
    let p, kind;
    if (ROADS.has(hw)) {
      const unpaved = UNPAVED.test(tags.surface || '') || !!tags.tracktype;
      if (hw === 'unclassified' && unpaved) {
        kind = 'off'; p = 80; reasons.push('Voie non revêtue de la voirie communale');
      } else if (hw === 'service') {
        kind = 'road'; p = 62; reasons.push('Voie de desserte : souvent privée, à vérifier');
      } else {
        kind = 'road'; p = 97; reasons.push('Route ouverte à la circulation');
      }
    } else if (hw === 'track') {
      kind = 'off'; p = 70; reasons.push('Chemin carrossable sans restriction connue (souvent chemin rural)');
      const tt = tags.tracktype;
      if (tt === 'grade1' || tt === 'grade2') { p += 4; reasons.push('Chemin stabilisé (' + tt + ')'); }
      if (tags.name) { p += 5; reasons.push('Chemin nommé : « ' + tags.name + ' »'); }
    } else if (hw === 'path') {
      kind = 'foot'; p = 25; reasons.push('Sentier : rarement ouvert aux véhicules à moteur');
    } else if (hw === 'bridleway') {
      kind = 'foot'; p = 10; reasons.push('Chemin équestre');
    } else {
      kind = 'foot'; p = 3; reasons.push('Voie piétonne ou cyclable');
    }

    // Tags explicites : le plus précis l'emporte (motorcycle > motor_vehicle > vehicle > access)
    const keys = ['motorcycle', 'motor_vehicle', 'vehicle', 'access'];
    let open = false;
    for (const k of keys) {
      const v = tags[k];
      if (!v) continue;
      if (YES.has(v)) { open = true; p = Math.max(p, 95); reasons.unshift('Indiqué ' + k + '=' + v + ' (autorisé)'); }
      else if (NO.has(v)) { p = 3; reasons.unshift('Indiqué ' + k + '=' + v + ' (interdit aux motos de loisir)'); }
      else if (PARTIAL.has(v)) { p = Math.min(p, kind === 'road' ? 50 : 40); reasons.unshift('Indiqué ' + k + '=' + v + ' (riverains ou ayants droit seulement)'); }
      else if (v === 'discouraged') { p = Math.min(p, 35); reasons.unshift('Circulation déconseillée'); }
      else continue;
      break;
    }
    if (tags.motorcar === 'no' && !tags.motorcycle && !tags.motor_vehicle && p > 40) {
      p = 40; reasons.unshift('Interdit aux voitures : peut-être aussi aux motos (panneau à vérifier)');
    }
    for (const k of ['motor_vehicle:conditional', 'motorcycle:conditional', 'access:conditional', 'vehicle:conditional']) {
      if (tags[k]) { p = Math.min(p, 45); reasons.unshift('Restriction temporaire : ' + tags[k]); break; }
    }
    // Forêt publique (contours ONF) : les routes forestières sont des voies privées du domaine,
    // généralement fermées aux véhicules à moteur en forêt domaniale. Les routes classées restent ouvertes.
    if (tags._f && !open && (kind !== 'road' || hw === 'service' || (hw === 'unclassified' && !tags.ref))) {
      const fn = tags._fn ? tags._fn.charAt(0).toLowerCase() + tags._fn.slice(1) : 'forêt publique';
      if (tags._f === 'D') { p = Math.min(p, 15); reasons.unshift('En ' + fn + ' : routes forestières généralement fermées aux véhicules à moteur, sauf panneau contraire'); }
      else { p = Math.min(p, 45); reasons.unshift('En ' + fn + ' (forêt publique) : circulation souvent réglementée, panneau à vérifier'); }
    }
    if (tags.smoothness === 'impassable') { reasons.push('Signalé impraticable dans OSM'); }
    return { p: Math.max(0, Math.min(100, p)), kind, reasons };
  }

  function status(p) { return p >= 70 ? 'vert' : p >= 40 ? 'orange' : 'rouge'; }

  // ---------- Barrières ----------
  const HARD_BARRIERS = new Set(['bollard', 'block', 'jersey_barrier', 'log', 'kissing_gate', 'stile', 'cycle_barrier', 'turnstile', 'full-height_turnstile', 'motorcycle_barrier']);
  const GATES = new Set(['gate', 'lift_gate', 'swing_gate', 'chain', 'sliding_gate']);
  function barrierEffect(tags) {
    const ok = YES.has(tags.motorcycle) || YES.has(tags.motor_vehicle);
    const no = NO.has(tags.access) || NO.has(tags.motor_vehicle) || NO.has(tags.motorcycle) || tags.locked === 'yes';
    if (ok) return { block: false, penalty: 0 };
    if (HARD_BARRIERS.has(tags.barrier)) return { block: true, penalty: 0, why: 'Obstacle (' + tags.barrier + ')' };
    if (GATES.has(tags.barrier)) return no ? { block: true, penalty: 0, why: 'Barrière fermée' } : { block: false, penalty: 300, why: 'Barrière (peut être fermée)' };
    return { block: false, penalty: 0 };
  }

  // ---------- Graphe ----------
  // ways : [{id, tags, nodes:[ids], geom:[[lat,lon],...]}]  barriers : Map(nodeId -> tags)
  // reports : [{lat, lon, type}] type ∈ barrage | interdit | autorise | impraticable | info
  // opts : {pref:1..5, uncertain:bool}
  function buildGraph(ways, barriers, reports, opts) {
    opts = opts || {};
    const pref = opts.pref || 3;
    const roadF = [1, 1.5, 2.5, 4, 8][Math.max(1, Math.min(5, pref)) - 1]; // au maximum, 1 km de route « coûte » 8 km de chemin
    const idx = new Map();
    const lat = [], lon = [], adj = [];
    const blockedNodes = new Set();
    const nodePenalty = new Map();
    const wayInfo = new Map();
    const rep = (reports || []).map(r => ({ ...r, cosLat: Math.cos(r.lat * RAD) }));

    function nodeIndex(id, la, lo) {
      let i = idx.get(id);
      if (i === undefined) { i = lat.length; idx.set(id, i); lat.push(la); lon.push(lo); adj.push([]); }
      return i;
    }
    function near(la, lo, r, m) { // distance rapide (équirectangulaire)
      const dx = (lo - r.lon) * RAD * r.cosLat * R, dy = (la - r.lat) * RAD * R;
      return dx * dx + dy * dy <= m * m;
    }

    for (const w of ways) {
      const a = applyReports(w, rep);
      wayInfo.set(w.id, a);
      if (opts.avoidWays && opts.avoidWays.has(w.id)) continue; // tronçon écarté par l'utilisateur
      const level = opts.level || 0;
      if (a.st === 'rouge' && (level < 2 || a.kind === 'foot')) continue;
      if (a.st === 'orange' && !opts.uncertain && level < 1) continue;
      let f;
      if (a.st === 'rouge') f = 25; // dernier recours : très pénalisé
      else if (a.kind === 'road' && a.st !== 'orange') f = roadF + (BIG_ROADS.has(w.tags.highway) ? 0.6 : 0);
      else f = a.st === 'vert' ? 1 : 1.35;
      if (a.rough) f *= 4;
      // éviter les nationales : fortement pénalisées (empruntées seulement s'il n'y a vraiment pas d'autre passage)
      if (opts.avoidN && (/^primary/.test(w.tags.highway || '') || /^N\s?\d/.test(w.tags.ref || ''))) f *= 12;
      const ow = w.tags.oneway === 'yes' || w.tags.oneway === '1' ? 1 : w.tags.oneway === '-1' ? -1 : 0;
      let prev = -1;
      for (let k = 0; k < w.nodes.length; k++) {
        const g = w.geom[k];
        if (!g) { prev = -1; continue; }
        const i = nodeIndex(w.nodes[k], g[0], g[1]);
        if (prev >= 0 && prev !== i) {
          const len = dist(lat[prev], lon[prev], lat[i], lon[i]);
          const e = { len, w: len * f, way: w.id };
          if (ow >= 0) adj[prev].push({ to: i, ...e });
          if (ow <= 0) adj[i].push({ to: prev, ...e });
        }
        prev = i;
      }
    }
    // Raccords : dans OpenStreetMap, beaucoup de chemins s'arrêtent à quelques mètres d'une route ou d'un autre chemin
    // sans y être reliés. On relie chaque bout isolé au point le plus proche (25 m max).
    {
      const GR = 0.0004, cellOf = (la, lo) => Math.floor(la / GR) + ':' + Math.floor(lo / GR), grid0 = new Map();
      for (let i = 0; i < lat.length; i++) { if (!adj[i].length) continue; const k = cellOf(lat[i], lon[i]); let c = grid0.get(k); if (!c) grid0.set(k, c = []); c.push(i); }
      const ends = [];
      for (let i = 0; i < lat.length; i++) if (adj[i].length === 1) ends.push(i);
      for (const i of ends) {
        const nb = new Set(adj[i].map(e => e.to)); let best = -1, bd = 25;
        const ky = Math.floor(lat[i] / GR), kx = Math.floor(lon[i] / GR);
        for (let y = ky - 1; y <= ky + 1; y++) for (let x = kx - 1; x <= kx + 1; x++) {
          const c = grid0.get(y + ':' + x); if (!c) continue;
          for (const j of c) { if (j === i || nb.has(j)) continue; const d = dist(lat[i], lon[i], lat[j], lon[j]); if (d < bd) { bd = d; best = j; } }
        }
        if (best >= 0) { const way = adj[i][0].way, e = { len: bd, w: bd * 1.5 + 5, way }; adj[i].push({ to: best, ...e }); adj[best].push({ to: i, ...e }); }
      }
    }
    // barrières OSM
    if (barriers) for (const [id, t] of barriers) {
      const i = idx.get(id);
      if (i === undefined) continue;
      const b = barrierEffect(t);
      if (b.block) blockedNodes.add(i); else if (b.penalty) nodePenalty.set(i, b.penalty);
    }
    // barrages signalés : bloque les nœuds à moins de 25 m
    for (const r of rep) {
      if (r.type !== 'barrage') continue;
      for (let i = 0; i < lat.length; i++) if (near(lat[i], lon[i], r, 25)) blockedNodes.add(i);
    }
    // index spatial pour l'accrochage
    const grid = new Map(), G = 0.005;
    for (let i = 0; i < lat.length; i++) {
      if (!adj[i].length || blockedNodes.has(i)) continue;
      const key = Math.floor(lat[i] / G) + ':' + Math.floor(lon[i] / G);
      let c = grid.get(key); if (!c) grid.set(key, c = []); c.push(i);
    }
    return { idx, lat, lon, adj, blockedNodes, nodePenalty, wayInfo, grid, G };
  }

  // Applique les signalements proches d'un chemin (à moins de 30 m d'un de ses points)
  function applyReports(w, rep) {
    let a = w._a || (w._a = assess(w.tags));
    let p = a.p, reasons = a.reasons, rough = w.tags.smoothness === 'impassable';
    for (const r of rep) {
      if (r.type === 'barrage' || r.type === 'info') continue;
      let hit = false;
      for (const g of w.geom) {
        if (!g) continue;
        const dx = (g[1] - r.lon) * RAD * r.cosLat * R, dy = (g[0] - r.lat) * RAD * R;
        if (dx * dx + dy * dy <= 900) { hit = true; break; }
      }
      if (!hit) continue;
      if (r.type === 'interdit') { p = 2; reasons = ['Signalé interdit par un utilisateur'].concat(reasons); }
      else if (r.type === 'autorise' && p > 10) { p = Math.max(p, 92); reasons = ['Vérifié autorisé par un utilisateur'].concat(reasons); }
      else if (r.type === 'impraticable') { rough = true; reasons = ['Signalé impraticable par un utilisateur'].concat(reasons); }
    }
    return { p, kind: a.kind, st: status(p), reasons, rough, name: w.tags.name || '', hw: w.tags.highway };
  }

  function snap(g, la, lo, maxM) {
    const ky = Math.floor(la / g.G), kx = Math.floor(lo / g.G);
    let best = -1, bd = Infinity;
    for (let r = 0; r <= 4; r++) {
      for (let y = ky - r; y <= ky + r; y++) for (let x = kx - r; x <= kx + r; x++) {
        if (Math.max(Math.abs(y - ky), Math.abs(x - kx)) !== r) continue;
        const c = g.grid.get(y + ':' + x); if (!c) continue;
        for (const i of c) { const d = dist(la, lo, g.lat[i], g.lon[i]); if (d < bd) { bd = d; best = i; } }
      }
      if (best >= 0 && bd < r * g.G * 111000 * 0.6) break;
    }
    return best >= 0 && bd <= (maxM || 3000) ? { i: best, d: bd } : null;
  }

  // ---------- A* ----------
  function astar(g, s, t) {
    const n = g.lat.length;
    const gs = new Float64Array(n).fill(Infinity);
    const from = new Int32Array(n).fill(-1);
    const fromWay = new Array(n);
    const closed = new Uint8Array(n);
    const heap = []; // [f, node]
    const push = (f, v) => { heap.push([f, v]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    const h = v => dist(g.lat[v], g.lon[v], g.lat[t], g.lon[t]);
    gs[s] = 0; push(h(s), s);
    while (heap.length) {
      const [, u] = pop();
      if (closed[u]) continue;
      if (u === t) break;
      closed[u] = 1;
      for (const e of g.adj[u]) {
        const v = e.to;
        if (closed[v] || (g.blockedNodes.has(v) && v !== t)) continue;
        const ng = gs[u] + e.w + (g.nodePenalty.get(v) || 0);
        if (ng < gs[v]) { gs[v] = ng; from[v] = u; fromWay[v] = e.way; push(ng + h(v), v); }
      }
    }
    if (gs[t] === Infinity) return null;
    const path = [], ways = [];
    for (let v = t; v !== -1; v = from[v]) { path.push(v); ways.push(fromWay[v]); }
    path.reverse(); ways.reverse(); // ways[k] = chemin emprunté pour arriver au nœud k
    return { path, ways };
  }

  // Itinéraire passant par plusieurs points [[lat,lon],...]
  function route(g, pts) {
    let coords = [], segWays = [], nodes = [];
    const gaps = []; let maxSnap = 0;
    for (let k = 0; k < pts.length; k++) {
      const sn = snap(g, pts[k][0], pts[k][1]);
      if (sn) { maxSnap = Math.max(maxSnap, sn.d); if (sn.d > 40) gaps.push([pts[k], [g.lat[sn.i], g.lon[sn.i]]]); }
    }
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = snap(g, pts[k][0], pts[k][1]), b = snap(g, pts[k + 1][0], pts[k + 1][1]);
      if (!a) return { error: 'Point ' + (k + 1) + ' trop loin d\'un chemin ou d\'une route praticable.' };
      if (!b) return { error: 'Point ' + (k + 2) + ' trop loin d\'un chemin ou d\'une route praticable.' };
      const r = astar(g, a.i, b.i);
      if (!r) return { error: 'Aucun passage autorisé trouvé entre le point ' + (k + 1) + ' et le point ' + (k + 2) + '. Essaie d\'inclure les chemins incertains ou d\'ajouter une étape.' };
      const start = nodes.length ? 1 : 0;
      for (let j = start; j < r.path.length; j++) { nodes.push(r.path[j]); segWays.push(r.ways[j]); }
    }
    coords = nodes.map(i => [g.lat[i], g.lon[i]]);
    const cum = [0];
    for (let j = 1; j < coords.length; j++) cum.push(cum[j - 1] + dist(coords[j - 1][0], coords[j - 1][1], coords[j][0], coords[j][1]));
    // répartition par statut
    const share = { vert: 0, orange: 0, rouge: 0, route: 0 };
    let seg = 'v'; // statut du tronçon arrivant à chaque point : R route, v vert, o orange, r rouge
    for (let j = 1; j < coords.length; j++) {
      const wi = g.wayInfo.get(segWays[j]);
      const d = cum[j] - cum[j - 1];
      if (!wi) { seg += 'v'; continue; }
      if (wi.kind === 'road' && wi.st === 'vert') { share.route += d; seg += 'R'; }
      else { share[wi.st] += d; seg += wi.st[0]; }
    }
    return { nodes, coords, cum, ways: segWays, seg, share, gaps, maxSnap, length: cum[cum.length - 1] || 0, instructions: instructions(g, nodes, coords, cum, segWays) };
  }

  // ---------- Consignes de navigation ----------
  function pointAt(coords, cum, k, back, m) { // point à m mètres avant/après k
    let j = k;
    if (back) { while (j > 0 && cum[k] - cum[j] < m) j--; } else { while (j < coords.length - 1 && cum[j] - cum[k] < m) j++; }
    return coords[j];
  }
  function instructions(g, nodes, coords, cum, segWays) {
    const out = [{ at: 0, type: 'depart', text: 'Départ', dist: 0 }];
    for (let k = 1; k < nodes.length - 1; k++) {
      const deg = g.adj[nodes[k]].length;
      const changeWay = segWays[k] !== segWays[k + 1];
      if (deg <= 2 && !changeWay) continue;
      const a = pointAt(coords, cum, k, true, 15), c = pointAt(coords, cum, k, false, 15), b = coords[k];
      const bin = bearing(a[0], a[1], b[0], b[1]), bout = bearing(b[0], b[1], c[0], c[1]);
      let ang = ((bout - bin + 540) % 360) - 180;
      const abs = Math.abs(ang);
      if (abs < 30) continue;
      const side = ang < 0 ? 'gauche' : 'droite';
      let type, text;
      if (abs > 150) { type = 'demi'; text = 'Faites demi-tour'; }
      else if (abs < 60) { type = 'leger-' + side; text = 'Serrez à ' + side; }
      else { type = side; text = 'Tournez à ' + side; }
      const wi = g.wayInfo.get(segWays[k + 1]);
      const onto = wi && wi.name ? 'sur ' + wi.name + (wi.st === 'orange' ? ' (statut incertain)' : '') : wi ? (wi.kind === 'road' && wi.st === 'vert' ? 'sur la route' : 'sur le chemin' + (wi.st === 'orange' ? ' (statut incertain)' : '')) : '';
      const prev = out[out.length - 1];
      if (prev.type !== 'depart' && cum[k] - prev.at < 12) continue; // évite les doublons
      out.push({ at: cum[k], type, text: text + (onto ? ' ' + onto : ''), idx: k });
    }
    out.push({ at: cum[cum.length - 1] || 0, type: 'arrivee', text: 'Vous êtes arrivé', idx: nodes.length - 1 });
    return out;
  }

  // Position projetée sur l'itinéraire (recherche autour du dernier indice connu)
  function locate(coords, cum, la, lo, from) {
    const c = Math.cos(la * RAD);
    let best = { d: Infinity, along: 0, idx: 0 };
    const s = Math.max(0, (from || 0) - 10), e = Math.min(coords.length - 1, (from || 0) + 400);
    for (let j = s; j < e; j++) {
      const ax = coords[j][1] * c, ay = coords[j][0], bx = coords[j + 1][1] * c, by = coords[j + 1][0];
      const px = lo * c, py = la;
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      let u = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; u = Math.max(0, Math.min(1, u));
      const qx = ax + u * dx, qy = ay + u * dy;
      const d = Math.hypot((px - qx), (py - qy)) * RAD * R;
      if (d < best.d) best = { d, idx: j, along: cum[j] + u * (cum[j + 1] - cum[j]) };
    }
    return best;
  }

  const Core = { dist, bearing, assess, status, barrierEffect, buildGraph, applyReports, snap, astar, route, instructions, locate };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core; else root.Core = Core;
})(typeof self !== 'undefined' ? self : this);
