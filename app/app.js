/* ROCCODURO – application (carte, données, itinéraire, navigation, signalements, hors ligne) */
{
'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const HOME = [48.5167, 1.8333]; // Ablis (78660)
const APP_VERSION = '__VERSION__'; // remplacé à la publication
const fmtD = m => m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0).replace('.', ',') + ' km';
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

// ---------- Réglages ----------
const DEF = { pref: 4, uncertain: false, avoidN: true, voice: true, base: 'photo', pseudo: '', sbUrl: '', sbKey: '', radius: 45, center: HOME, over: [] };
let S = DEF;
try { S = Object.assign({}, DEF, JSON.parse(localStorage.getItem('rcd-settings') || '{}')); } catch (e) {}
const saveS = () => { try { localStorage.setItem('rcd-settings', JSON.stringify(S)); } catch (e) {} };
// Thème : sombre (par défaut), clair, ou comme le téléphone
function applyTheme() {
  const t = S.theme === 'sombre' || (S.theme === 'auto' && !matchMedia('(prefers-color-scheme: light)').matches) ? 'sombre' : 'clair'; // clair par défaut
  document.documentElement.dataset.theme = t;
  const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = t === 'clair' ? '#ffffff' : '#0b1630';
}
applyTheme();
try { matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme); } catch (e) {}

// ---------- Petits outils d'interface ----------
let toastT;
function toast(t, ms) { const el = $('#toast'); el.textContent = t; el.style.display = 'block'; clearTimeout(toastT); if (ms !== 0) toastT = setTimeout(() => el.style.display = 'none', ms || 2600); }
function hideToast() { $('#toast').style.display = 'none'; }
function openSheet(html) { $('#sheetBody').innerHTML = html; $('#sheet').classList.add('open'); const c = $('#sheetBody [data-close]'); if (c) c.onclick = closeSheet; }
function closeSheet() { $('#sheet').classList.remove('open'); pick = null; }
const X = '<button data-close aria-label="Fermer"><svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>';

// ---------- Stockage local (IndexedDB) ----------
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('roccoduro', 3);
    r.onupgradeneeded = () => {
      const d = r.result, has = n => d.objectStoreNames.contains(n);
      if (!has('cells')) d.createObjectStore('cells');
      if (!has('reports')) d.createObjectStore('reports', { keyPath: 'id' });
      if (!has('routes')) d.createObjectStore('routes', { keyPath: 'id' });
      if (!has('places')) d.createObjectStore('places', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function idb(store, mode, fn, retry) {
  try {
    const d = await db();
    d.onclose = () => { dbp = null; };
    d.onversionchange = () => { try { d.close(); } catch (e) {} dbp = null; };
    return await new Promise((res, rej) => { const tx = d.transaction(store, mode); const st = tx.objectStore(store); const q = fn(st); tx.oncomplete = () => res(q && q.result); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('abort')); });
  } catch (e) {
    // Safari (iPhone) ferme parfois la connexion : on la rouvre et on réessaie une fois
    dbp = null;
    if (!retry) return idb(store, mode, fn, true);
    console.warn('IDB', e); return undefined;
  }
}

// ---------- Carte ----------
const IGN = (layer, fmt, tms) => 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=' + layer + '&STYLE=normal&TILEMATRIXSET=' + (tms || 'PM') + '&FORMAT=' + fmt + '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const RETINA = (window.devicePixelRatio || 1) > 1.5;
// Surcouche « hybride » sur la vue satellite : noms des lieux et grands axes (IGN)
const HYB = {
  noms: { n: 'Noms des villes et lieux', url: IGN('GEOGRAPHICALNAMES.NAMES', 'image/png', 'PM_6_18') },
  routes: { n: 'Routes et grands axes', url: IGN('TRANSPORTNETWORKS.ROADS', 'image/png', 'PM_6_18') }
};
const BASES = {
  ign: { n: 'IGN Plan', url: IGN('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', 'image/png'), o: { maxNativeZoom: 18, attribution: '© IGN' } },
  photo: { n: 'Satellite (photo aérienne IGN 20 cm)', url: IGN('ORTHOIMAGERY.ORTHOPHOTOS', 'image/jpeg'), sharp: true, o: { maxNativeZoom: 19, attribution: '© IGN' } },
  topo: { n: 'OpenTopoMap (relief)', url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', o: { maxNativeZoom: 17, subdomains: 'abc', attribution: '© OpenTopoMap, © OSM' } },
  osm: { n: 'OpenStreetMap', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', o: { maxNativeZoom: 19, attribution: '© OpenStreetMap' } }
};
const OVERS = {
  forets: { n: 'Forêts publiques (ONF)', l: 'FORETS.PUBLIQUES' },
  rn: { n: 'Réserves naturelles nationales', l: 'PROTECTEDAREAS.RN' },
  apb: { n: 'Arrêtés de protection de biotope', l: 'PROTECTEDAREAS.APB' }
};
const map = L.map('map', { zoomControl: false, center: S.center || HOME, zoom: 13, maxZoom: 19, tapHold: true });
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
window.RMAP = map;
map.attributionControl.setPrefix('Données © contributeurs OpenStreetMap');
let baseLayer;
function setBase(k) {
  if (!BASES[k]) k = 'ign';
  if (baseLayer) map.removeLayer(baseLayer);
  const b = BASES[k];
  // sur écran Retina on charge les images du niveau de zoom suivant : image bien plus nette
  const o = Object.assign({ maxZoom: 19, crossOrigin: true, errorTileUrl: BLANK }, b.o);
  o.base = true; if (RETINA && b.sharp && !document.body.classList.contains('nav3d')) o.tileSize = 128;
  baseLayer = L.tileLayer(b.url, o).addTo(map);
  baseLayer.bringToBack();
  S.base = k; saveS();
  drawHybrid();
  const sb = document.getElementById('bSat'); if (sb) sb.classList.toggle('on', k === 'photo');
}
// Routes IGN converties en gris clair, pixel par pixel (fonctionne aussi sur iPhone)
// Les noms des villes passent au-dessus des traits colorés des chemins
map.createPane('labels'); map.getPane('labels').style.zIndex = 450; map.getPane('labels').style.pointerEvents = 'none';
const GreyTiles = L.TileLayer.extend({
  createTile(coords, done) {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const x = c.getContext('2d'); x.drawImage(img, 0, 0, 256, 256);
        const d = x.getImageData(0, 0, 256, 256), a = d.data;
        for (let i = 0; i < a.length; i += 4) { const g = Math.min(255, (a[i] * 0.3 + a[i + 1] * 0.59 + a[i + 2] * 0.11) * 1.25 + 30); a[i] = a[i + 1] = a[i + 2] = g; a[i + 3] *= 0.85; }
        x.putImageData(d, 0, 0);
      } catch (e) {}
      done(null, c);
    };
    img.onerror = () => done(null, c);
    img.src = this.getTileUrl(coords);
    return c;
  }
});
const hybLayers = {};
function drawHybrid() {
  for (const k in HYB) {
    const on = S.base === 'photo' && (S.hyb || { noms: true, routes: true })[k] !== false;
    if (on && !hybLayers[k]) hybLayers[k] = (k === 'routes' ? new GreyTiles(HYB[k].url, { minZoom: 6, maxNativeZoom: 18, maxZoom: 19, attribution: '© IGN', zIndex: 5 }) : L.tileLayer(HYB[k].url, { minZoom: 6, maxNativeZoom: 18, maxZoom: 19, crossOrigin: true, errorTileUrl: BLANK, attribution: '© IGN', pane: 'labels' })).addTo(map);
    if (!on && hybLayers[k]) { map.removeLayer(hybLayers[k]); delete hybLayers[k]; }
  }
}
setBase(S.base);
const overLayers = {};
function setOver(k, on) {
  if (on && !overLayers[k]) overLayers[k] = L.tileLayer.wms('https://data.geopf.fr/wms-r/wms', { layers: OVERS[k].l, format: 'image/png', transparent: true, opacity: 0.45, crossOrigin: true, attribution: '© IGN' }).addTo(map);
  if (!on && overLayers[k]) { map.removeLayer(overLayers[k]); delete overLayers[k]; }
  S.over = Object.keys(overLayers); saveS();
}
(S.over || []).forEach(k => OVERS[k] && setOver(k, true));
const canvas = L.canvas({ padding: 0.3, tolerance: 8 });
const chemins = L.layerGroup().addTo(map);
const barrierLayer = L.layerGroup();
const reportLayer = L.layerGroup().addTo(map);
const routeLayer = L.layerGroup().addTo(map);
const pointLayer = L.layerGroup().addTo(map);

// ---------- Données OpenStreetMap par cases ----------
const DLAT = 0.08, DLON = 0.12, MINZ = 12;
let lastLoadError = '';
const ways = new Map(), barriers = new Map(), cells = new Map(), pending = new Map();
const cellKey = (la, lo) => Math.floor(la / DLAT) + '_' + Math.floor(lo / DLON);
const cellBox = k => { const [i, j] = k.split('_').map(Number); return [i * DLAT, j * DLON, (i + 1) * DLAT, (j + 1) * DLON]; };
function keysFor(s, w, n, e) {
  const out = [];
  for (let i = Math.floor(s / DLAT); i <= Math.floor(n / DLAT); i++) for (let j = Math.floor(w / DLON); j <= Math.floor(e / DLON); j++) out.push(i + '_' + j);
  return out;
}
const HW = 'track|path|bridleway|unclassified|residential|living_street|service|road|tertiary|tertiary_link|secondary|secondary_link|primary|primary_link';
const SKIP_SERVICE = /^(driveway|parking_aisle|drive-through|emergency_access)$/;
const KEEP = /^(highway|tracktype|surface|smoothness|access|motor_vehicle|motorcycle|vehicle|motorcar|oneway|name|ref|service|barrier|locked|.*:conditional)$/;
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
let opBusy = 0; // nombre de réponses « serveur saturé » récentes
async function overpass(q, onWait) {
  let last, wait = 2000;
  for (let attempt = 0; attempt < 9; attempt++) {
    const url = OVERPASS[attempt % OVERPASS.length];
    try {
      const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      const txt = await r.text();
      let j = null;
      try { j = JSON.parse(txt); } catch (e) {}
      // une réponse n'est valable que si c'est du JSON complet, sans erreur d'exécution
      if (r.ok && j && Array.isArray(j.elements) && !/error|timed out|out of memory/i.test(j.remark || '')) { opBusy = 0; return j; }
      last = new Error(r.status === 429 || r.status >= 500 || /capacity|busy|rate/i.test(txt) ? 'Serveur OpenStreetMap saturé' : 'Réponse invalide du serveur (' + r.status + ')');
    } catch (e) { last = new Error('Serveur OpenStreetMap injoignable'); }
    opBusy++;
    if (attempt % OVERPASS.length === OVERPASS.length - 1 || attempt === 0) {
      onWait && onWait(Math.round(wait / 1000));
      await sleep(wait); wait = Math.min(wait * 2, 20000);
    }
  }
  throw last;
}
function slim(tags) { const o = {}; for (const k in tags) if (KEEP.test(k)) o[k] = tags[k]; return o; }
async function fetchCell(k, onWait) {
  const [s, w, n, e] = cellBox(k), bb = s + ',' + w + ',' + n + ',' + e;
  const j = await overpass('[out:json][timeout:90];(way["highway"~"^(' + HW + ')$"](' + bb + ');node["barrier"](' + bb + '););out body geom qt;', onWait);
  const data = { t: Date.now(), w: [], b: [] };
  for (const el of j.elements || []) {
    if (el.type === 'way' && el.tags && el.geometry) {
      if (el.tags.highway === 'service' && SKIP_SERVICE.test(el.tags.service || '')) continue;
      const g = [];
      for (const p of el.geometry) g.push(p ? Math.round(p.lat * 1e6) / 1e6 : null, p ? Math.round(p.lon * 1e6) / 1e6 : null);
      data.w.push({ i: el.id, t: slim(el.tags), n: el.nodes, g });
    } else if (el.type === 'node' && el.tags && el.tags.barrier) {
      data.b.push({ i: el.id, la: el.lat, lo: el.lon, t: slim(el.tags) });
    }
  }
  if (!data.w.length) throw new Error('Réponse vide du serveur'); // jamais mise en cache
  return data;
}
function ingest(k, data) {
  const ids = [];
  for (const x of data.w) {
    if (!ways.has(x.i)) {
      const geom = [];
      for (let q = 0; q < x.g.length; q += 2) geom.push(x.g[q] == null ? null : [x.g[q], x.g[q + 1]]);
      ways.set(x.i, { id: x.i, tags: x.t, nodes: x.n, geom });
    }
    ids.push(x.i);
  }
  for (const b of data.b) barriers.set(b.i, { lat: b.la, lon: b.lo, tags: b.t });
  cells.set(k, { ids, bids: data.b.map(b => b.i), t: data.t, p: data.p || [] });
}
async function loadCell(k, forceNet) {
  if (cells.has(k) && !forceNet) return true;
  const isDep = depCellSet().has(k), pk = (isDep ? 'd:' : '') + k; // un département installé passe avant un chargement OSM en cours
  if (pending.has(pk)) return pending.get(pk);
  const p = (async () => {
    if (isDep) return loadDepCell(k);
    if (!forceNet) {
      const c = await idb('cells', 'readonly', st => st.get(k));
      if (c && ((c.w && c.w.length) || c.src === 'dep')) { ingest(k, c); return true; } // une case vide venant d'Overpass est ignorée et rechargée
    }
    if (!navigator.onLine) return false;
    const data = await fetchCell(k, sec => toast('Serveur OpenStreetMap saturé, nouvel essai dans ' + sec + ' s…', 0));
    await idb('cells', 'readwrite', st => st.put(data, k));
    ingest(k, data);
    return true;
  })().catch(e => { console.warn(k, e); lastLoadError = e.message; return false; }).finally(() => pending.delete(pk));
  pending.set(pk, p);
  return p;
}
async function ensureCells(keys, onProg, stopRef) {
  let done = 0, fail = 0, i = 0;
  const worker = async () => {
    while (i < keys.length) {
      if (stopRef && stopRef.stop) return;
      const k = keys[i++];
      const ok = await loadCell(k);
      if (!ok) fail++;
      done++; onProg && onProg(done, keys.length, fail);
    }
  };
  await worker();
  return { done, fail };
}

// ---------- Signalements ----------
const RTYPES = {
  barrage: { l: 'Barrière / barrage', c: '#d6332a', d: 'Passage physiquement fermé' },
  interdit: { l: 'Panneau d\'interdiction', c: '#7d1414', d: 'B0, B7b, arrêté municipal…' },
  autorise: { l: 'Vérifié : autorisé', c: '#1f9d49', d: 'Chemin ouvert, pas de panneau' },
  impraticable: { l: 'Impraticable', c: '#9a6400', d: 'Boue, ornières, arbre tombé' },
  info: { l: 'Autre info', c: '#0060de', d: 'Gué, danger, point de vue…' }
};
let reports = [];
let repPrep = [];
function prepReports() { repPrep = reports.map(r => ({ lat: r.lat, lon: r.lon, type: r.type, cosLat: Math.cos(r.lat * Math.PI / 180) })); }
async function loadReports() { reports = (await idb('reports', 'readonly', st => st.getAll())) || []; prepReports(); drawReports(); }
async function saveReport(r) { await idb('reports', 'readwrite', st => st.put(r)); }
function flagIcon(c) { return L.divIcon({ className: '', iconSize: [30, 34], iconAnchor: [6, 32], html: '<svg width="30" height="34" viewBox="0 0 30 34"><path d="M6 33V3" stroke="#111" stroke-width="3"/><path d="M6 3h20l-5 7 5 7H6z" fill="' + c + '" stroke="#fff" stroke-width="2"/></svg>' }); }
function drawReports() {
  reportLayer.clearLayers();
  for (const r of reports) {
    const t = RTYPES[r.type] || RTYPES.info;
    L.marker([r.lat, r.lon], { icon: flagIcon(t.c), keyboard: false }).on('click', ev => { L.DomEvent.stop(ev); showReport(r); }).addTo(reportLayer);
  }
}
function showReport(r) {
  const t = RTYPES[r.type] || RTYPES.info;
  const d = r.created_at ? new Date(r.created_at).toLocaleDateString('fr-FR') : '';
  openSheet('<h2>' + esc(t.l) + X + '</h2><p>' + (r.comment ? esc(r.comment) : '<span class="small">Pas de commentaire</span>') + '</p><p class="small">' + esc(r.author || 'Anonyme') + (d ? ' · ' + esc(d) : '') + (r.synced ? ' · partagé' : r.mine ? ' · sur ce téléphone uniquement' : '') + '</p>' +
    (r.mine ? '<button class="danger" id="delRep">Supprimer mon signalement</button>' : ''));
  const b = $('#delRep');
  if (b) b.onclick = async () => {
    reports = reports.filter(x => x.id !== r.id);
    await idb('reports', 'readwrite', st => st.delete(r.id));
    if (r.synced && sbOn()) sb('DELETE', '?id=eq.' + encodeURIComponent(r.id)).catch(() => {});
    afterReportsChange(); closeSheet(); toast('Signalement supprimé');
  };
}
function afterReportsChange() { prepReports(); drawReports(); restyle(); graphCache = null; }
function reportForm(lat, lon) {
  let type = null;
  openSheet('<h2>Nouveau signalement' + X + '</h2><div class="chips">' +
    Object.entries(RTYPES).map(([k, t]) => '<button data-t="' + k + '"><span class="dot" style="background:' + t.c + '"></span><span>' + esc(t.l) + '<br><span class="small">' + esc(t.d) + '</span></span></button>').join('') +
    '</div><label for="rc">Commentaire (optionnel)</label><textarea id="rc" maxlength="300" placeholder="Ex. : barrière cadenassée, panneau B0 posé en 2026…"></textarea>' +
    '<p class="small">Le signalement agit sur les chemins à moins de 30 m. ' + (sbOn() ? 'Il sera partagé avec les autres utilisateurs.' : 'Partage non configuré : il reste sur ce téléphone (Réglages pour partager).') + '</p>' +
    '<button class="pri" id="rs" style="width:100%">Enregistrer</button>');
  for (const b of document.querySelectorAll('.chips button')) b.onclick = () => { type = b.dataset.t; document.querySelectorAll('.chips button').forEach(x => x.classList.toggle('sel', x === b)); };
  $('#rs').onclick = async () => {
    if (!type) { toast('Choisis un type de signalement'); return; }
    const r = { id: uid(), lat: +lat.toFixed(6), lon: +lon.toFixed(6), type, comment: $('#rc').value.trim().slice(0, 300), author: S.pseudo || 'Anonyme', created_at: new Date().toISOString(), mine: true, synced: false };
    reports.push(r); await saveReport(r); afterReportsChange(); closeSheet(); toast('Signalement enregistré');
    syncReports();
  };
}
// Serveur commun (Supabase) : signalements pour tous, endroits partagés dans un groupe d'amis
const SB_URL = 'https://psrkydfmmvlvkwtexzyc.supabase.co', SB_KEY = 'sb_publishable_UrSrznT-SEgIqODAymMdAQ_Le4Ubtdy'; // renseignés pour tous les utilisateurs (clé publique, protégée par les règles de la base)
const sbUrl = () => (S.sbUrl || SB_URL).replace(/\/+$/, ''), sbKey = () => S.sbKey || SB_KEY;
const sbOn = () => !!(sbUrl() && sbKey());
async function sbT(table, method, q, body, prefer) {
  const k = sbKey(), h = { apikey: k, 'Content-Type': 'application/json', Prefer: prefer || 'return=minimal' };
  if (!k.startsWith('sb_')) h.Authorization = 'Bearer ' + k; // anciennes clés « anon »
  const r = await fetch(sbUrl() + '/rest/v1/' + table + (q || ''), { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error('Partage : erreur ' + r.status);
  return method === 'GET' ? r.json() : null;
}
const sb = (method, q, body) => sbT('reports', method, q, body);
let syncing = false;
async function syncReports(verbose) {
  if (!sbOn() || !navigator.onLine || syncing) return;
  syncing = true;
  try {
    for (const r of reports.filter(x => x.mine && !x.synced)) {
      await sb('POST', '', { id: r.id, lat: r.lat, lon: r.lon, type: r.type, comment: r.comment, author: r.author, created_at: r.created_at });
      r.synced = true; await saveReport(r);
    }
    const remote = await sb('GET', '?select=id,lat,lon,type,comment,author,created_at&order=created_at.desc&limit=5000');
    const mine = new Map(reports.filter(r => r.mine).map(r => [r.id, r]));
    const next = reports.filter(r => r.mine || r.imported);
    const seen = new Set(next.map(r => r.id));
    for (const x of remote) if (!seen.has(x.id) && RTYPES[x.type]) next.push(Object.assign({}, x, { synced: true, mine: mine.has(x.id) }));
    // les signalements des autres supprimés à distance disparaissent
    await idb('reports', 'readwrite', st => { st.clear(); for (const r of next) st.put(r); });
    reports = next; afterReportsChange();
    if (verbose) toast(remote.length + ' signalements partagés chargés');
  } catch (e) { if (verbose) toast(e.message || 'Partage indisponible', 4000); }
  finally { syncing = false; }
}

// ---------- Dessin des chemins ----------
const drawn = new Map();
const COL = { vert: '#1f9d49', orange: '#f08c00', rouge: '#d6332a' };
function styleFor(w) {
  const a = Core.applyReports(w, repPrep);
  w._st = a;
  // en ville, pas de traits de couleur par défaut (on n'y roule pas) : réglable dans les calques
  if (!S.showUrban && (w.tags._u || (a.kind === 'road' && /^(residential|living_street|service)$/.test(w.tags.highway)))) return null;
  // traits fins pour consulter la carte, plus épais pendant le guidage
  const z = map.getZoom(), wt = NAV.on ? (z >= 16 ? 6 : z >= 14 ? 4.5 : 3) : (z >= 16 ? 3.5 : z >= 14 ? 2.6 : 2);
  if (a.kind === 'road') return a.st === 'vert' ? null : { color: COL[a.st], weight: wt - 1, opacity: 0.9, dashArray: '2 6' };
  if (a.kind === 'foot') return { color: COL[a.st], weight: Math.max(2, wt - 2), opacity: 0.85, dashArray: '6 6' };
  return { color: COL[a.st], weight: wt, opacity: 0.92 };
}
function drawWay(w) {
  if (drawn.has(w.id)) return;
  const st = styleFor(w);
  if (!st) { drawn.set(w.id, null); return; }
  const segs = []; let cur = [];
  for (const g of w.geom) { if (g) cur.push(g); else if (cur.length) { segs.push(cur); cur = []; } }
  if (cur.length) segs.push(cur);
  const pl = L.polyline(segs, Object.assign({ renderer: canvas, interactive: true, lineCap: 'round' }, st));
  pl.on('click', ev => { L.DomEvent.stop(ev); if (pick) return mapPick(ev.latlng); showWay(w, ev.latlng); });
  pl.addTo(chemins);
  drawn.set(w.id, pl);
}
function redrawBarriers() { barrierLayer.clearLayers(); drawnB.clear(); drawCells(visibleKeys()); }
function restyle() {
  for (const [id, pl] of drawn) {
    const w = ways.get(id); if (!w) continue;
    const st = styleFor(w);
    if (pl && st) pl.setStyle(st);
    else if (pl && !st) { chemins.removeLayer(pl); drawn.set(id, null); }
    else if (!pl && st) { drawn.delete(id); drawWay(w); }
  }
}
function drawCells(keys) {
  for (const k of keys) { const c = cells.get(k); if (!c) continue; for (const id of c.ids) drawWay(ways.get(id)); }
  if (map.getZoom() >= 14) for (const k of keys) { const c = cells.get(k); if (!c) continue; for (const id of c.bids) drawBarrier(id); }
  drawPois(keys);
}
// ---------- Stations-service et gendarmeries ----------
const poiLayers = { f: L.layerGroup(), g: L.layerGroup() };
const drawnP = new Set();
const POI = {
  f: { n: 'Station-service', c: '#0060de', svg: '<path d="M6 20V5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v15M5 20h11M8 8h5M15 10h2a1 1 0 0 1 1 1v5a1 1 0 0 0 2 0V9l-2-3"/>' },
  g: { n: 'Gendarmerie / police', c: '#1b2b5c', svg: '<path d="M12 3 5 6v5c0 4.5 3 7.7 7 9 4-1.3 7-4.5 7-9V6z"/><path d="M14.5 10.5A2.5 2.5 0 1 0 14.5 14h-2"/>' }
};
function poiOn(t) { return t === 'f' ? !!S.poiFuel : !!S.poiPolice; }
function drawPois(keys) {
  for (const t of ['f', 'g']) { if (poiOn(t) && map.getZoom() >= 11) poiLayers[t].addTo(map); else map.removeLayer(poiLayers[t]); }
  for (const k of keys) {
    const c = cells.get(k); if (!c || !c.p) continue;
    for (const [la, lo, kind, name] of c.p) {
      const t = kind === 'f' ? 'f' : 'g', key = la + ',' + lo;
      if (drawnP.has(key)) continue; drawnP.add(key);
      const P = POI[t];
      L.marker([la, lo], { keyboard: false, zIndexOffset: 500, icon: L.divIcon({ className: '', iconSize: [44, 44], iconAnchor: [22, 22], html: '<div style="width:44px;height:44px;border-radius:50%;background:' + P.c + ';border:3px solid #fff;display:grid;place-items:center;box-shadow:0 2px 8px #000a"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' + P.svg + '</svg></div>' }) })
        .on('click', ev => { L.DomEvent.stop(ev); openSheet('<h2>' + esc(name || P.n) + X + '</h2><p class="small">' + esc(P.n) + (kind === 'p' ? ' (police)' : '') + ' · donnée OpenStreetMap</p><button class="pri" id="poiGo" style="width:100%">Aller ici</button>'); $('#poiGo').onclick = () => { setDest({ lat: la, lon: lo, label: name || P.n }); }; })
        .addTo(poiLayers[t]);
    }
  }
}
function visibleKeys() { const b = map.getBounds(); return keysFor(b.getSouth(), b.getWest(), b.getNorth(), b.getEast()); }
const drawnB = new Set();
function drawBarrier(id) {
  if (drawnB.has(id)) return; const b = barriers.get(id); if (!b) return;
  if (!S.showUrban && b.tags._u) return;
  const eff = Core.barrierEffect(b.tags); if (!eff.block && !eff.penalty) return;
  drawnB.add(id);
  L.circleMarker([b.lat, b.lon], { renderer: canvas, radius: 5, color: '#111', weight: 2, fillColor: eff.block ? '#d6332a' : '#def503', fillOpacity: 1 })
    .on('click', ev => { L.DomEvent.stop(ev); openSheet('<h2>' + esc(eff.why) + X + '</h2><p class="small">Donnée OpenStreetMap (barrier=' + esc(b.tags.barrier) + ').' + (eff.block ? ' L\'itinéraire évite ce point.' : ' L\'itinéraire peut passer, avec une pénalité.') + '</p><a href="https://www.openstreetmap.org/node/' + id + '" target="_blank" rel="noopener">Voir sur OpenStreetMap</a>'); })
    .addTo(barrierLayer);
}
let viewT;
async function refreshView() {
  const z = map.getZoom();
  $('#zoomhint').style.display = z < MINZ ? 'block' : 'none';
  if (z < MINZ) { map.removeLayer(chemins); map.removeLayer(barrierLayer); drawPois([]); return; }
  if (!map.hasLayer(chemins)) chemins.addTo(map);
  if (z >= 14) { if (!map.hasLayer(barrierLayer)) barrierLayer.addTo(map); } else map.removeLayer(barrierLayer);
  const b = map.getBounds();
  const keys = keysFor(b.getSouth(), b.getWest(), b.getNorth(), b.getEast());
  if (keys.length > 16) return;
  const missing = keys.filter(k => !cells.has(k));
  drawCells(keys.filter(k => cells.has(k)));
  if (missing.length) {
    toast('Chargement des chemins…', 0);
    const r = await ensureCells(missing);
    hideToast();
    if (r.fail) toast(navigator.onLine ? (lastLoadError || 'Chargement impossible') + ' : déplace un peu la carte pour réessayer' : 'Hors ligne : zone non téléchargée', 5000);
    drawCells(missing);
  }
}
let lastZ = map.getZoom();
map.on('moveend', () => {
  clearTimeout(viewT); viewT = setTimeout(refreshView, 250);
  const z = map.getZoom();
  if ((z >= 14) !== (lastZ >= 14) || (z >= 16) !== (lastZ >= 16)) restyle();
  lastZ = z;
  S.center = [map.getCenter().lat, map.getCenter().lng]; saveS();
});

// Lien Street View officiel de Google Maps (ouvre l'appli Google Maps si elle est installée, sinon le navigateur)
const svUrl = (la, lo) => 'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=' + la.toFixed(6) + ',' + lo.toFixed(6);
// Avec une clé Google (gratuite pour l'intégration), Street View s'ouvre dans une bulle, sans quitter l'appli
const GKEY = 'AIzaSyDXZsl6SJFnxOKgpdpkWSN63q34phJjSyk'; // clé publique de l'appli, limitée au site roccoduro.github.io et à Maps Embed API
const gkey = () => GKEY || S.gkey || '';
// Street View n'existe que sur les routes : on se place sur la route goudronnée la plus proche, tournée vers le point choisi
const SVROADS = /^(primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|road)$/;
function nearestRoad(la, lo, maxM) {
  let best = null, bd = maxM || 400;
  const cosl = Math.cos(la * Math.PI / 180), d = 0.006;
  for (const k of keysFor(la - d, lo - d / cosl, la + d, lo + d / cosl)) {
    const c = cells.get(k); if (!c) continue;
    for (const id of c.ids) {
      const w = ways.get(id); if (!w || !SVROADS.test(w.tags.highway || '')) continue;
      for (let i = 0; i + 1 < w.geom.length; i++) {
        const a = w.geom[i], b = w.geom[i + 1]; if (!a || !b) continue;
        const ax = (a[1] - lo) * cosl, ay = a[0] - la, bx = (b[1] - lo) * cosl, by = b[0] - la, dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
        const u = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
        const px = ax + u * dx, py = ay + u * dy, dist = Math.hypot(px, py) * 111320;
        if (dist < bd) { bd = dist; best = [la + py, lo + px / cosl, dist]; }
      }
    }
  }
  return best;
}
function streetView(la, lo, heading) {
  if (!gkey()) { window.open(svUrl(la, lo), '_blank', 'noopener'); return; }
  const road = nearestRoad(la, lo);
  if (road && road[2] > 8) { if (heading == null && road[2] > 15) heading = Core.bearing(road[0], road[1], la, lo); la = road[0]; lo = road[1]; }
  const src = 'https://www.google.com/maps/embed/v1/streetview?key=' + encodeURIComponent(gkey()) + '&location=' + la.toFixed(6) + ',' + lo.toFixed(6) + '&fov=90' + (heading != null ? '&heading=' + Math.round(heading) : '') + '&language=fr';
  let box = $('#svBox');
  if (!box) { box = document.createElement('div'); box.id = 'svBox'; document.body.appendChild(box); }
  box.innerHTML = '<div class="svh"><b>Street View</b><a href="' + svUrl(la, lo) + '" target="_blank" rel="noopener">Ouvrir dans Maps</a><button id="svX" aria-label="Fermer">✕</button></div><iframe src="' + src + '" allowfullscreen loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe><div class="svn">Image noire = pas de Street View ici. Essaie un peu plus loin sur la route.</div>';
  box.classList.add('on');
  $('#svX').onclick = () => { box.classList.remove('on'); box.innerHTML = ''; };
}
document.addEventListener('click', ev => { const a = ev.target.closest && ev.target.closest('a.svlink'); if (a && gkey()) { ev.preventDefault(); streetView(+a.dataset.la, +a.dataset.lo, a.dataset.h ? +a.dataset.h : null); } });
const svBtn = (la, lo, h) => '<a class="svlink" data-la="' + la + '" data-lo="' + lo + '"' + (h != null ? ' data-h="' + Math.round(h) + '"' : '') + ' href="' + svUrl(la, lo) + '" target="_blank" rel="noopener"><svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="5" r="2.5"/><path d="M9 21v-6H7.5v-4a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v4H15v6"/></svg>Voir en Street View</a>';
function showWay(w, ll) {
  const a = w._st || Core.applyReports(w, repPrep);
  const lbl = { vert: 'Probablement autorisé', orange: 'Statut incertain', rouge: a.p <= 5 ? 'Interdit' : 'Très probablement interdit' }[a.st];
  const t = w.tags;
  const info = [t.name, t.tracktype ? 'type ' + t.tracktype.replace('grade', '') + '/5' : '', t.surface ? 'surface : ' + t.surface : ''].filter(Boolean).join(' · ');
  openSheet('<h2>' + lbl + X + '</h2><div class="prob" style="color:' + COL[a.st] + '">' + a.p + ' %</div><div class="small">probabilité estimée que la moto homologuée y soit autorisée</div>' +
    '<div class="bar2"><span style="width:' + a.p + '%;background:' + COL[a.st] + '"></span></div>' +
    (info ? '<p>' + esc(info) + '</p>' : '') + '<ul class="reasons">' + a.reasons.map(r => '<li>' + esc(r) + '</li>').join('') + '</ul>' +
    '<p class="small">Le panneau sur place fait toujours foi (B0, B7b, arrêté municipal, propriété privée).</p>' +
    '<div class="row"><button class="pri" id="wGo">Aller ici</button><button id="wVia">Passer par ce chemin</button></div><div class="row" style="margin-top:8px"><button id="wRep">Signaler ici</button>' + svBtn(ll.lat, ll.lng) + '</div>' +
    '<p><a href="https://www.openstreetmap.org/way/' + w.id + '" target="_blank" rel="noopener">Voir ou corriger dans OpenStreetMap</a></p>');
  $('#wGo').onclick = () => { setDest({ lat: ll.lat, lon: ll.lng, label: w.tags.name || 'Point sur la carte' }); };
  $('#wVia').onclick = () => { addVia({ lat: ll.lat, lon: ll.lng, label: w.tags.name || 'Chemin choisi' }); };
  $('#wRep').onclick = () => reportForm(ll.lat, ll.lng);
}

// ---------- Recherche ----------
let qT;
$('#q').addEventListener('input', () => {
  clearTimeout(qT);
  const v = $('#q').value.trim();
  if (v.length < 3) { $('#results').style.display = 'none'; return; }
  qT = setTimeout(() => geocode(v), 350);
});
// Recherche d'adresse ou de lieu (IGN, puis Base Adresse Nationale) + mes endroits enregistrés
async function geoSearch(v) {
  const c = map.getCenter();
  const qs = '?q=' + encodeURIComponent(v) + '&limit=6&lat=' + c.lat.toFixed(4) + '&lon=' + c.lng.toFixed(4);
  let feats = [];
  for (const base of ['https://data.geopf.fr/geocodage/search', 'https://api-adresse.data.gouv.fr/search/']) {
    try { const r = await fetch(base + qs); if (r.ok) { feats = (await r.json()).features || []; break; } } catch (e) {}
  }
  const nv = v.toLowerCase();
  const mine = places.filter(pl => (pl.name + ' ' + (PTYPES[pl.type] || {}).l).toLowerCase().includes(nv)).slice(0, 4);
  return mine.map(pl => ({ properties: { label: '★ ' + pl.name, context: (PTYPES[pl.type] || PTYPES.autre).l + ' · mes endroits' }, geometry: { coordinates: [pl.lon, pl.lat] }, place: pl })).concat(feats);
}
async function geocode(v) {
  const feats = await geoSearch(v);
  const box = $('#results');
  box.innerHTML = feats.length ? feats.map((f, i) => '<button data-i="' + i + '">' + esc(f.properties.label) + '<br><span class="small">' + esc(f.properties.context || '') + '</span></button>').join('') : '<div style="padding:12px" class="small">' + (navigator.onLine ? 'Aucun résultat' : 'Recherche indisponible hors ligne') + '</div>';
  box.style.display = 'block';
  box.querySelectorAll('button').forEach(b => b.onclick = () => {
    const f = feats[+b.dataset.i], [lo, la] = f.geometry.coordinates;
    box.style.display = 'none'; $('#q').blur();
    map.setView([la, lo], 15);
    if (f.place) showPlace(f.place); else placeMenu(la, lo, f.properties.label);
  });
}
map.on('click', ev => { $('#results').style.display = 'none'; if (pick) mapPick(ev.latlng); });
// Petite vibration (Android : API de vibration ; iPhone : astuce de l'interrupteur natif, iOS 18+)
const hapticEl = (() => { try { const l = document.createElement('label'); l.style.display = 'none'; l.innerHTML = '<input type="checkbox" switch>'; document.body.appendChild(l); return l; } catch (e) { return null; } })();
function haptic() { try { if (NATIVE) plug('Haptics').impact({ style: 'MEDIUM' }); else if (navigator.vibrate) navigator.vibrate(15); else if (hapticEl) hapticEl.click(); } catch (e) {} }
map.on('contextmenu', ev => { haptic(); placeMenu(ev.latlng.lat, ev.latlng.lng); });
let tempMk;
function placeMenu(la, lo, label) {
  if (tempMk) map.removeLayer(tempMk);
  tempMk = L.circleMarker([la, lo], { radius: 9, color: '#111', weight: 3, fillColor: '#def503', fillOpacity: 1 }).addTo(map);
  openSheet('<h2>' + esc(label || 'Ce point') + X + '</h2><div class="row"><button class="pri" id="pGo">Aller ici</button><button id="pFrom">Partir d\'ici</button></div><div class="row" style="margin-top:8px"><button id="pVia">Ajouter comme étape</button><button id="pRep">Signaler ici</button></div><div class="row" style="margin-top:8px"><button id="pSave" class="blue">★ Enregistrer l\'endroit</button>' + svBtn(la, lo) + '</div>');
  const p = { lat: la, lon: lo, label: label || 'Point sur la carte' };
  $('#pSave').onclick = () => placeForm({ lat: la, lon: lo, name: label || '' });
  $('#pGo').onclick = () => setDest(p);
  $('#pFrom').onclick = () => { setPoint(0, p); autoRoute(); };
  $('#pVia').onclick = () => addVia(p);
  $('#pRep').onclick = () => reportForm(la, lo);
}

// ---------- Mes endroits (spots enregistrés sur ce téléphone) ----------
const PTYPES = {
  spot: { l: 'Spot enduro', c: '#def503', i: '<circle cx="5.6" cy="17.6" r="3.4" stroke-width="2.4"/><circle cx="18.2" cy="10" r="3.4" stroke-width="2.4"/><path d="M5.6 17.6 9.6 14.6h3.2l2.6-4.4 1-3.6-3.4.4-4.6 3.8-6.2.6 1.6 1.4 3.2-.2z" fill="currentColor" stroke-width="1"/><path d="M18.2 10 15.8 5.2M14.6 4.6l2.4-.8M14.2 6l5.8-.8" stroke-width="1.8"/><circle cx="10.4" cy="3.2" r="2" fill="currentColor" stroke="none"/><path d="M10.6 5.6 9 9.8l2.6 1.4-.6 2.6M10.8 6.4l3.8-1.8" stroke-width="2.2"/>' }, // moto cross en wheeling
  vue: { l: 'Point de vue', c: '#5bc0ff', i: '<circle cx="12" cy="12" r="3"/><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/>' },
  depart: { l: 'Départ / parking', c: '#0060de', i: '<path d="M7 20V4h6a4 4 0 0 1 0 8H7"/>' },
  pause: { l: 'Pause / resto', c: '#f08c00', i: '<path d="M6 3v8a3 3 0 0 0 6 0V3M9 3v18M17 3c-2 2-2 6 0 8v10"/>' },
  autre: { l: 'Autre', c: '#b38cff', i: '<circle cx="12" cy="10" r="3"/><path d="M12 21s-7-6-7-11a7 7 0 0 1 14 0c0 5-7 11-7 11z"/>' }
};
let places = [];
const placeLayer = L.layerGroup().addTo(map);
async function loadPlaces() { places = (await idb('places', 'readonly', st => st.getAll())) || []; drawPlaces(); }
function drawPlaces() {
  placeLayer.clearLayers();
  if (S.showPlaces === false) return;
  for (const pl of places) {
    const t = PTYPES[pl.type] || PTYPES.autre;
    L.marker([pl.lat, pl.lon], { zIndexOffset: 700, icon: L.divIcon({ className: '', iconSize: [40, 48], iconAnchor: [20, 46], html: '<svg width="40" height="48" viewBox="0 0 40 48"><path d="M20 47C20 47 4 30 4 18a16 16 0 0 1 32 0c0 12-16 29-16 29z" fill="#0b1630" stroke="' + t.c + '" stroke-width="3"/><g transform="translate(8 6)" fill="none" color="' + t.c + '" stroke="' + t.c + '" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' + t.i + '</g></svg>' }) })
      .on('click', ev => { L.DomEvent.stop(ev); showPlace(pl); }).addTo(placeLayer);
  }
}
function placeForm(pl) {
  let type = pl.type || 'spot';
  openSheet('<h2>' + (pl.id ? 'Modifier l\'endroit' : 'Enregistrer l\'endroit') + X + '</h2>' +
    '<label for="plN">Nom</label><input type="text" id="plN" maxlength="50" value="' + esc(pl.name || '') + '" placeholder="Ex. Butte de sable, gué du moulin…">' +
    '<label>Type</label><div class="chips2">' + Object.entries(PTYPES).map(([k, t]) => '<button data-pt="' + k + '"' + (k === type ? ' class="sel"' : '') + '>' + esc(t.l) + '</button>').join('') + '</div>' +
    '<label for="plC">Note (optionnel)</label><textarea id="plC" maxlength="300" placeholder="Terrain, accès, conseils…">' + esc(pl.note || '') + '</textarea>' +
    (S.group ? '<div class="toggle"><span>Partager avec mon groupe (' + esc(S.group) + ')</span><input type="checkbox" id="plSh"' + (pl.id ? (pl.shared ? ' checked' : '') : ' checked') + '></div>' : '<p class="small">Pour partager tes endroits avec tes amis, crée ou rejoins un groupe dans ton profil.</p>') +
    '<button class="pri" id="plOk" style="width:100%;margin-top:12px">Enregistrer</button>');
  document.querySelectorAll('[data-pt]').forEach(b => b.onclick = () => { type = b.dataset.pt; document.querySelectorAll('[data-pt]').forEach(x => x.classList.toggle('sel', x === b)); });
  $('#plOk').onclick = async () => {
    const name = $('#plN').value.trim() || (PTYPES[type] || PTYPES.autre).l;
    const sh = $('#plSh'), share = !!(sh && sh.checked && S.group);
    const rec = { id: pl.id || uid(), lat: +(+pl.lat).toFixed(6), lon: +(+pl.lon).toFixed(6), name, type, note: $('#plC').value.trim().slice(0, 300), created_at: pl.created_at || new Date().toISOString(), mine: true, author: S.pseudo || 'Moi', shared: share, grp: share ? S.group : null, pending: share };
    if (pl.shared && !share) unsharePlace(pl);
    await idb('places', 'readwrite', st => st.put(rec));
    places = places.filter(x => x.id !== rec.id).concat(rec); drawPlaces();
    if (tempMk) { map.removeLayer(tempMk); tempMk = null; }
    closeSheet(); toast('Endroit enregistré : ' + name + (share ? ' (partagé avec ton groupe)' : ''));
    if (share) syncPlaces();
  };
}
function showPlace(pl) {
  const t = PTYPES[pl.type] || PTYPES.autre;
  const friend = pl.mine === false;
  openSheet('<h2>' + esc(pl.name) + X + '</h2><p class="small">' + esc(t.l) + (friend ? ' · partagé par ' + esc(pl.author || 'un ami') : (pl.shared ? ' · partagé avec ton groupe' : '')) + ' · le ' + new Date(pl.created_at).toLocaleDateString('fr-FR') + '</p>' + (pl.note ? '<p>' + esc(pl.note) + '</p>' : '') +
    '<button class="pri" id="plGo" style="width:100%">Aller ici</button>' +
    '<div class="row" style="margin-top:8px"><button id="plFrom">Partir d\'ici</button><button id="plVia">Ajouter comme étape</button></div>' +
    '<div class="row" style="margin-top:8px">' + (friend ? '' : '<button id="plEdit">Modifier</button>') + svBtn(pl.lat, pl.lon) + '</div>' +
    (friend ? '' : '<button class="danger" id="plDel" style="width:100%;margin-top:8px">Supprimer cet endroit</button>'));
  const p = { lat: pl.lat, lon: pl.lon, label: pl.name };
  $('#plGo').onclick = () => { if (!R.pts[0]) R.pts[0] = { gps: true, label: 'Ma position' }; setDest(p); };
  $('#plFrom').onclick = () => { setPoint(0, p); autoRoute(); };
  $('#plVia').onclick = () => addVia(p);
  if (friend) return;
  $('#plEdit').onclick = () => placeForm(pl);
  $('#plDel').onclick = async () => {
    const b = $('#plDel'); if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Confirmer la suppression'; return; }
    if (pl.shared) unsharePlace(pl);
    await idb('places', 'readwrite', st => st.delete(pl.id)); places = places.filter(x => x.id !== pl.id); drawPlaces(); closeSheet(); toast('Endroit supprimé');
  };
}
async function unsharePlace(pl) { if (sbOn() && pl.id) { try { await sbT('places', 'DELETE', '?id=eq.' + encodeURIComponent(pl.id)); } catch (e) {} } }
let syncingP = false;
async function syncPlaces(verbose) {
  if (!sbOn() || !S.group || !navigator.onLine || syncingP) return;
  syncingP = true;
  try {
    for (const p of places.filter(x => x.mine !== false && x.shared && (x.pending || x.grp !== S.group))) {
      await sbT('places', 'POST', '?on_conflict=id', [{ id: p.id, grp: S.group, lat: p.lat, lon: p.lon, name: p.name.slice(0, 60), type: p.type, note: p.note || '', author: (p.author || S.pseudo || 'Moi').slice(0, 30), created_at: p.created_at }], 'resolution=merge-duplicates,return=minimal');
      p.pending = false; p.grp = S.group; await idb('places', 'readwrite', st => st.put(p));
    }
    const remote = await sbT('places', 'GET', '?grp=eq.' + encodeURIComponent(S.group) + '&select=id,lat,lon,name,type,note,author,created_at&limit=3000');
    const mineList = places.filter(p => p.mine !== false), myIds = new Set(mineList.map(p => p.id));
    const next = mineList.concat(remote.filter(r => !myIds.has(r.id) && PTYPES[r.type]).map(r => Object.assign({}, r, { mine: false, shared: true })));
    const before = places.filter(p => p.mine === false).length, after = next.length - mineList.length;
    await idb('places', 'readwrite', st => { st.clear(); for (const p of next) st.put(p); });
    places = next; drawPlaces();
    if (verbose || after > before) toast(after + ' endroit(s) partagé(s) par ton groupe', 2500);
  } catch (e) { if (verbose) toast(e.message || 'Partage indisponible', 4000); }
  finally { syncingP = false; }
}
// Groupe d'amis : un code partagé par lien (#groupe-CODE)
function newGroupCode() { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c = 'RCD-'; const r = crypto.getRandomValues(new Uint8Array(6)); for (const x of r) c += a[x % a.length]; return c; }
const inviteUrl = () => location.origin + location.pathname + '#groupe-' + S.group;
async function shareInvite() {
  const text = 'Rejoins mon groupe ROCCODURO pour voir nos spots enduro sur la carte : ' + inviteUrl();
  try { if (navigator.share) { await navigator.share({ title: 'ROCCODURO', text }); return; } } catch (e) { if (e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text); toast('Lien d\'invitation copié : colle-le dans WhatsApp', 3500); } catch (e) { toast(inviteUrl(), 8000); }
}
function joinGroup(code) {
  code = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40);
  if (code.length < 4) { toast('Code de groupe invalide'); return false; }
  S.group = code; saveS(); syncPlaces(true); return true;
}
if (/^#groupe-/i.test(location.hash)) {
  const code = decodeURIComponent(location.hash.slice(8));
  try { history.replaceState(null, '', location.pathname); } catch (e) {}
  setTimeout(() => { if (S.group !== code.toUpperCase() && joinGroup(code)) toast('Tu as rejoint le groupe ' + S.group + ' : les spots de tes amis vont apparaître', 4000); }, 1800);
}
function placesPanel() {
  const list = places.slice().sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  openSheet('<h2>Mes endroits' + X + '</h2>' + '<p class="small">' + (S.group ? 'Groupe <b>' + esc(S.group) + '</b> : les endroits partagés de tes amis apparaissent ici.' : 'Crée ou rejoins un groupe (icône profil) pour voir les spots de tes amis.') + '</p>' + (list.length ? list.map(pl => {
    const t = PTYPES[pl.type] || PTYPES.autre;
    return '<div class="saved"><button class="sv-open" data-pl="' + esc(pl.id) + '"><b>' + esc(pl.name) + '</b><span class="small">' + esc(t.l) + (pl.mine === false ? ' · par ' + esc(pl.author || 'un ami') : pl.shared ? ' · partagé' : '') + '</span></button><button class="pri" data-plgo="' + esc(pl.id) + '">Y aller</button><span></span></div>';
  }).join('') : '<p class="small">Aucun endroit pour l\'instant. Fais un appui long sur la carte, puis « Enregistrer l\'endroit ».</p>'));
  const by = id => places.find(x => x.id === id);
  document.querySelectorAll('[data-pl]').forEach(b => b.onclick = () => { const pl = by(b.dataset.pl); map.setView([pl.lat, pl.lon], 15); showPlace(pl); });
  document.querySelectorAll('[data-plgo]').forEach(b => b.onclick = () => { const pl = by(b.dataset.plgo); if (!R.pts[0]) R.pts[0] = { gps: true, label: 'Ma position' }; setDest({ lat: pl.lat, lon: pl.lon, label: pl.name }); });
}

// ---------- Position GPS ----------
let me = null, meMk = null, meAcc = null, follow = false;
function meIcon(h) { return L.divIcon({ className: '', iconSize: [34, 34], iconAnchor: [17, 17], html: '<svg width="34" height="34" viewBox="0 0 34 34" style="transform:rotate(' + (h || 0) + 'deg)"><circle cx="17" cy="17" r="11" fill="#0060de" stroke="#fff" stroke-width="3"/>' + (h != null ? '<path d="M17 3l6 10H11z" fill="#0060de" stroke="#fff" stroke-width="2"/>' : '') + '</svg>' }); }
function onPos(p) {
  const c = p.coords;
  let h = c.heading;
  if ((h == null || isNaN(h)) && me && Core.dist(me.lat, me.lon, c.latitude, c.longitude) > 4) h = Core.bearing(me.lat, me.lon, c.latitude, c.longitude);
  else if (h == null || isNaN(h)) h = me ? me.h : null;
  me = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, speed: c.speed, h, t: Date.now() };
  const ll = [me.lat, me.lon];
  if (!meMk) { meMk = L.marker(ll, { icon: meIcon(h), zIndexOffset: 1000, interactive: false }).addTo(map); meAcc = L.circle(ll, { radius: c.accuracy, weight: 1, color: '#0060de', fillOpacity: 0.08, interactive: false }).addTo(map); }
  else { if (!NAV.on) { meMk.setLatLng(ll); meAcc.setLatLng(ll); } meMk.setIcon(meIcon(document.body.classList.contains('nav3d') ? 0 : h)); meAcc.setRadius(c.accuracy); }
  const v3 = document.body.classList.contains('nav3d');
  if (NAV.on) navTarget(); else if (follow) map.setView(ll, Math.max(map.getZoom(), 15));
  if (NAV.on) navUpdate();
}
let watchId = null;
// ---------- Appli native (iPhone / Android via Capacitor) : GPS en arrière-plan, écran allumé, vibrations ----------
const CAP = window.Capacitor;
const NATIVE = !!(CAP && CAP.isNativePlatform && CAP.isNativePlatform());
const plug = n => { try { return CAP.Plugins[n] || CAP.registerPlugin(n); } catch (e) { return null; } };
let bgWatcher = null;
async function startBgGps() {
  if (!NATIVE || bgWatcher) return;
  try {
    const BG = plug('BackgroundGeolocation');
    bgWatcher = await BG.addWatcher({ backgroundTitle: 'ROCCODURO', backgroundMessage: 'Guidage en cours', requestPermissions: true, stale: false, distanceFilter: 2 }, (loc, err) => {
      if (err) { if (err.code === 'NOT_AUTHORIZED') toast('Autorise la localisation « Toujours » pour ROCCODURO dans les réglages du téléphone', 5000); return; }
      if (loc) onPos({ coords: { latitude: loc.latitude, longitude: loc.longitude, accuracy: loc.accuracy, speed: loc.speed, heading: loc.bearing } });
    });
  } catch (e) { console.warn(e); }
}
async function stopBgGps() { if (!bgWatcher) return; try { await plug('BackgroundGeolocation').removeWatcher({ id: bgWatcher }); } catch (e) {} bgWatcher = null; }
function keepAwake(on) { if (!NATIVE) return; try { const K = plug('KeepAwake'); on ? K.keepAwake() : K.allowSleep(); } catch (e) {} }
function startWatch() {
  if (watchId != null || !navigator.geolocation) return;
  watchId = navigator.geolocation.watchPosition(onPos, e => { if (e.code === 1) toast('Autorise la localisation pour ce site dans les réglages du navigateur', 5000); else if (!me) toast('Recherche du signal GPS…', 3000); }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
}
function getPos() {
  if (me && Date.now() - me.t < 120000) return Promise.resolve(me); // téléphone immobile : le GPS ne renvoie pas toujours de nouvelle position
  startWatch();
  return new Promise((res, rej) => {
    const t0 = Date.now();
    try { navigator.geolocation.getCurrentPosition(p => { if (!me || me.t < t0) { me = Object.assign({}, me || {}, { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() }); } }, () => {}, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }); } catch (e) {}
    const iv = setInterval(() => { if (me && me.t >= t0 - 20000) { clearInterval(iv); res(me); } else if (Date.now() - t0 > 20000) { clearInterval(iv); rej(new Error('Position GPS introuvable')); } }, 300);
  });
}
$('#bLocate').onclick = async () => {
  follow = true; $('#bLocate').classList.add('on');
  try { const p = await getPos(); map.setView([p.lat, p.lon], 16); } catch (e) { toast(e.message); }
};
map.on('dragstart', () => { follow = false; $('#bLocate').classList.remove('on'); });

// ---------- Itinéraire ----------
const R = { pts: [{ gps: true, label: 'Ma position' }, null], res: null, graph: null, graphKeys: '', avoid: new Set() };
let pick = null; // {kind:'pt', i} | {kind:'report'}
let graphCache = null;
function setPoint(i, p) { R.pts[i] = p; drawPoints(); }
function drawPoints() {
  pointLayer.clearLayers();
  R.pts.forEach((p, i) => {
    if (!p || p.gps) return;
    const lbl = i === 0 ? 'A' : i === R.pts.length - 1 ? 'B' : String(i);
    L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', iconSize: [30, 30], iconAnchor: [15, 15], html: '<div style="width:30px;height:30px;border-radius:50%;background:#def503;border:3px solid #111;display:grid;place-items:center;font-weight:800;color:#111">' + lbl + '</div>' }), draggable: true })
      .on('dragend', ev => { const ll = ev.target.getLatLng(); R.pts[i] = { lat: ll.lat, lon: ll.lng, label: 'Point déplacé' }; if (R.res) computeRoute(); })
      .addTo(pointLayer);
  });
}
function mapPick(ll) {
  const p = pick; pick = null;
  if (!p) return;
  if (p.kind === 'report') { reportForm(ll.lat, ll.lng); return; }
  if (p.kind === 'via') { addVia({ lat: ll.lat, lon: ll.lng, label: 'Chemin choisi' }); return; }
  if (p.i === R.pts.length - 1) setDest({ lat: ll.lat, lon: ll.lng, label: 'Point sur la carte' });
  else { setPoint(p.i, { lat: ll.lat, lon: ll.lng, label: 'Point sur la carte' }); autoRoute(); }
}
// Dès que le départ et l'arrivée sont connus, l'itinéraire se calcule tout seul
function autoRoute() { if (R.pts[0] && R.pts[R.pts.length - 1]) computeRoute(); else routePanel(); }
function setDest(p) { R.avoid.clear(); setPoint(R.pts.length - 1, p); autoRoute(); }
function addVia(p) {
  // insère l'étape au bon endroit le long du trajet actuel
  let at = R.pts.length - 1;
  if (R.res && !R.res.error && R.ptsResolved && R.ptsResolved.length === R.pts.length) {
    const near = nearestIdx(R.res.coords, p.lat, p.lon); const wa = wpAlongs(R.res, R.ptsResolved);
    const along = R.res.cum[near]; at = 1; while (at < R.pts.length - 1 && wa[at - 1] < along) at++;
  }
  R.pts.splice(at, 0, p); drawPoints(); autoRoute();
}
function nearestIdx(coords, la, lo) { let b = 0, bd = Infinity; for (let j = 0; j < coords.length; j++) { const d = (coords[j][0] - la) ** 2 + ((coords[j][1] - lo) * 0.66) ** 2; if (d < bd) { bd = d; b = j; } } return b; }
function routePanel() {
  if (tempMk) { map.removeLayer(tempMk); tempMk = null; }
  const n = R.pts.length;
  const rows = R.pts.map((p, i) => {
    const b = i === 0 ? 'A' : i === n - 1 ? 'B' : String(i);
    const lab = p ? (p.gps ? 'Ma position (GPS)' : p.label) : (i === n - 1 ? 'Choisir l\'arrivée' : 'Choisir');
    return '<div class="pt"><b>' + b + '</b><input type="search" enterkeyhint="search" autocomplete="off" class="v' + (pick && pick.i === i ? ' pick' : '') + '" data-addr="' + i + '"' + (p ? ' value="' + esc(lab) + '"' : '') + ' placeholder="' + (p ? '' : 'Adresse, ville ou lieu…') + '"><button data-map="' + i + '" aria-label="Choisir sur la carte">Carte</button>' +
      (i === 0 ? '<button data-gps="0" aria-label="Ma position">GPS</button>' : (i < n - 1 ? '<button data-del="' + i + '" aria-label="Retirer l\'étape">✕</button>' : '<button data-swap aria-label="Inverser">⇅</button>')) + '<div class="ptres" id="ptres' + i + '"></div></div>';
  }).join('');
  let res = '';
  if (R.res && !R.res.error) {
    const r = R.res, L0 = r.length || 1, sh = r.share;
    const offPct = Math.round((sh.vert + sh.orange) / L0 * 100);
    res = '<hr><div class="stat"><div><strong>' + fmtD(r.length) + '</strong>distance</div><div><strong>' + offPct + ' %</strong>de chemins</div><div><strong>' + Math.round(r.length / 1000 / 25 * 60) + ' min</strong>≈ à 25 km/h</div></div>' +
      '<div class="mix"><span style="width:' + sh.vert / L0 * 100 + '%;background:#1f9d49"></span><span style="width:' + sh.orange / L0 * 100 + '%;background:#f08c00"></span><span style="width:' + sh.route / L0 * 100 + '%;background:#0060de"></span><span style="width:' + sh.rouge / L0 * 100 + '%;background:#d6332a"></span></div>' +
      '<div class="small">Le tracé suit ces couleurs : bleu = route, vert = chemin probablement autorisé, orange = incertain, rouge = probablement interdit</div>' +
      routeNote(r) +
      (R.avoid.size ? '<p class="small">' + R.avoid.size + ' tronçon(s) évité(s) · <a href="#" id="rUnav">tout rétablir</a></p>' : '') +
      '<button class="pri" id="rNav" style="width:100%;margin-top:12px;min-height:56px;font-size:19px">Démarrer le guidage</button>' +
      '<div class="row" style="margin-top:8px"><button id="rSave" class="blue">' + (R.savedId ? 'Sauvegardé ✓' : 'Sauvegarder l\'itinéraire') + '</button><button id="rGpx">GPX</button><button id="rOff">Hors ligne</button></div>';
  } else if (R.res && R.res.error) res = '<p class="err">' + esc(R.res.error) + '</p>';
  openSheet('<h2>Itinéraire' + X + '</h2><div class="row" style="margin-bottom:10px"><button class="ghost" id="rSaved">Mes itinéraires</button><button class="ghost" id="rPlaces">★ Mes endroits</button></div>' + rows +
    '<label for="rPref">Priorité aux chemins : <b id="rPrefL"></b></label><input type="range" id="rPref" min="1" max="5" step="1" value="' + S.pref + '">' +
    '<details class="opts"' + (R.optsOpen ? ' open' : '') + '><summary>Options : étapes, nationales…</summary>' +
    '<button class="ghost" id="rAdd" style="width:100%;margin:4px 0 6px">+ Ajouter une étape</button>' +
    '<div class="toggle"><span>Passer aussi par les chemins incertains (orange)</span><input type="checkbox" id="rUnc"' + (S.uncertain ? ' checked' : '') + '></div>' +
    '<div class="toggle"><span>Éviter les nationales</span><input type="checkbox" id="rAvN"' + (S.avoidN ? ' checked' : '') + '></div></details>' +
    '<button class="pri" id="rGo" style="width:100%;min-height:52px">Calculer l\'itinéraire</button>' + res);
  const prefL = ['', 'le plus direct', 'quelques chemins', 'équilibré', 'beaucoup de chemins', 'maximum de chemins'];
  $('#rPrefL').textContent = prefL[S.pref];
  $('#rPref').oninput = e => { S.pref = +e.target.value; $('#rPrefL').textContent = prefL[S.pref]; saveS(); graphCache = null; };
  $('#rPref').onchange = () => { if (R.res && !R.res.error && R.pts[0] && R.pts[R.pts.length - 1]) computeRoute(); }; // recalcul dès qu'on lâche le curseur
  $('#rUnc').onchange = e => { S.uncertain = e.target.checked; saveS(); graphCache = null; };
  $('#rAvN').onchange = e => { S.avoidN = e.target.checked; saveS(); graphCache = null; };
  document.querySelectorAll('[data-map]').forEach(b => b.onclick = () => { pick = { kind: 'pt', i: +b.dataset.map }; $('#sheet').classList.remove('open'); toast('Touche la carte pour placer le point', 4000); });
  document.querySelectorAll('[data-addr]').forEach(inp => {
    const i = +inp.dataset.addr, box = $('#ptres' + i), old = inp.value; let t;
    inp.onfocus = () => { inp.select(); };
    inp.onblur = () => setTimeout(() => { box.style.display = 'none'; if (!inp.dataset.done) inp.value = old; }, 250);
    inp.oninput = () => {
      clearTimeout(t); const v = inp.value.trim();
      if (v.length < 3) { box.style.display = 'none'; return; }
      t = setTimeout(async () => {
        const feats = await geoSearch(v);
        if (inp.value.trim() !== v) return;
        box.innerHTML = feats.length ? feats.map((f, j) => '<button data-j="' + j + '">' + esc(f.properties.label) + '<br><span class="small">' + esc(f.properties.context || '') + '</span></button>').join('')
          : '<div class="small" style="padding:10px">' + (navigator.onLine ? 'Aucun résultat' : 'Recherche d\'adresse indisponible hors ligne') + '</div>';
        box.style.display = 'block';
        box.querySelectorAll('button').forEach(bt => bt.onmousedown = bt.ontouchstart = ev => {
          ev.preventDefault();
          const f = feats[+bt.dataset.j], [lo, la] = f.geometry.coordinates;
          inp.dataset.done = '1'; inp.blur();
          R.avoid.clear(); setPoint(i, { lat: la, lon: lo, label: f.place ? f.place.name : f.properties.label }); autoRoute();
        });
      }, 350);
    };
  });
  document.querySelectorAll('[data-gps]').forEach(b => b.onclick = () => { setPoint(0, { gps: true, label: 'Ma position' }); autoRoute(); });
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { R.pts.splice(+b.dataset.del, 1); drawPoints(); autoRoute(); });
  const sw = $('[data-swap]'); if (sw) sw.onclick = () => { R.pts.reverse(); if (!R.pts[R.pts.length - 1] || R.pts[R.pts.length - 1].gps) { /* GPS ne peut être qu'au départ */ R.pts[R.pts.length - 1] = null; } drawPoints(); autoRoute(); };
  $('#rAdd').onclick = () => { R.pts.splice(R.pts.length - 1, 0, null); routePanel(); };
  $('#rGo').onclick = computeRoute;
  const op = document.querySelector('.opts'); op.ontoggle = () => { R.optsOpen = op.open; };
  const nv = $('#rNav'); if (nv) nv.onclick = startNav;
  const gx = $('#rGpx'); if (gx) gx.onclick = () => exportGpx();
  const un = $('#rUnav'); if (un) un.onclick = ev => { ev.preventDefault(); R.avoid.clear(); computeRoute(); };
  const sv = $('#rSave'); if (sv) sv.onclick = () => { if (!R.savedId) saveForm(); };
  $('#rSaved').onclick = savedPanel;
  $('#rPlaces').onclick = placesPanel;
  const of = $('#rOff'); if (of) of.onclick = prepRouteOffline;
}
$('#bRoute').onclick = routePanel;

async function resolvePts() {
  const out = [];
  for (let i = 0; i < R.pts.length; i++) {
    const p = R.pts[i];
    if (!p) { if (i > 0 && i < R.pts.length - 1) continue; throw new Error(i === 0 ? 'Choisis un point de départ' : 'Choisis une arrivée'); }
    if (p.gps) { const m = await getPos(); out.push([m.lat, m.lon]); } else out.push([p.lat, p.lon]);
  }
  return out;
}
async function graphFor(pts, level) {
  let s = 90, w = 180, n = -90, e = -180;
  for (const [la, lo] of pts) { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo); }
  const pad = Math.max(0.03, (n - s + e - w) * 0.15);
  const keys = keysFor(s - pad, w - pad, n + pad, e + pad);
  if (keys.length > 90) throw new Error('Trajet trop long pour un seul calcul : ajoute des étapes plus proches ou découpe la sortie.');
  const missing = keys.filter(k => !cells.has(k));
  if (missing.length) {
    const r = await ensureCells(missing, (d, t) => toast('Chargement des chemins ' + d + '/' + t + '…', 0));
    hideToast();
    if (r.fail) throw new Error(navigator.onLine ? (lastLoadError || 'Chargement impossible') + ' : les chemins de cette zone n\'ont pas pu être chargés. Réessaie dans une minute (le serveur public OpenStreetMap est parfois saturé).' : 'Hors ligne : cette zone n\'a pas été téléchargée.');
  }
  const sig = keys.join(',') + '|' + S.pref + S.uncertain + !!S.avoidN + level + '|' + reports.length + '|' + [...R.avoid].join(',');
  if (graphCache && graphCache.sig === sig) return graphCache.g;
  const ids = new Set(); const bars = new Map();
  for (const k of keys) { const c = cells.get(k); if (!c) continue; c.ids.forEach(i => ids.add(i)); c.bids.forEach(i => { const b = barriers.get(i); if (b) bars.set(i, b.tags); }); }
  const list = []; for (const i of ids) list.push(ways.get(i));
  const g = Core.buildGraph(list, bars, reports, { pref: S.pref, uncertain: S.uncertain, level, avoidN: !!S.avoidN, avoidWays: R.avoid });
  graphCache = { sig, g };
  return g;
}
// Toujours fournir un itinéraire : chemins verts + routes, puis chemins incertains, puis (dernier recours) voies interdites signalées
async function routeWithFallback(pts) {
  let best = null;
  for (let level = 0; level <= 2; level++) {
    if (level === 1 && S.uncertain) continue;
    if (level === 2 && best) break; // voies interdites seulement si aucun autre passage n'existe
    const g = await graphFor(pts, level);
    await sleep(10);
    const r = Core.route(g, pts);
    if (!r.error) { r.level = level; if (!best || r.maxSnap < best.r.maxSnap - 50) best = { r, g }; if (r.maxSnap <= 150) break; }
    else if (!best && level === 2) return { r, g };
  }
  return best;
}
async function computeRoute() {
  try {
    const pts = await resolvePts();
    toast('Calcul de l\'itinéraire…', 0);
    await sleep(30);
    const { r, g } = await routeWithFallback(pts);
    hideToast();
    R.res = r; R.graph = g; R.ptsResolved = pts; R.savedId = null;
    drawRoute();
    if (!r.error && !NAV.on) map.fitBounds(L.latLngBounds(r.coords), { paddingTopLeft: [20, 80], paddingBottomRight: [20, 320] });
  } catch (e) { hideToast(); R.res = { error: e.message }; }
  if (!NAV.on) routePanel();
}
// Le tracé prend la couleur de ce qu'il emprunte : bleu = route, vert / orange / rouge = chemin selon son statut
const SEGCOL = { R: '#0060de', v: '#1f9d49', o: '#f08c00', r: '#d6332a' };
function drawRoute() {
  routeLayer.clearLayers();
  const r = R.res; if (!r || r.error) return;
  const RW = NAV.on ? [10, 8, 4] : [12.5, 10, 5.5]; // contour sombre, contour jaune fluo, couleur
  L.polyline(r.coords, { color: '#0b1630', weight: RW[0], opacity: 0.85, interactive: false }).addTo(routeLayer);
  L.polyline(r.coords, { color: '#def503', weight: RW[1], opacity: 1, interactive: false }).addTo(routeLayer); // contour jaune fluo : l'itinéraire ressort sur les chemins verts
  const seg = r.seg || '';
  let cur = [r.coords[0]], ch = seg[1] || 'R';
  const flush = () => { if (cur.length > 1) L.polyline(cur, { color: SEGCOL[ch] || SEGCOL.R, weight: RW[2], opacity: 1, interactive: !NAV.on, dashArray: ch === 'r' ? '10 8' : null, lineCap: 'round' }).on('click', ev => { L.DomEvent.stop(ev); if (pick) return mapPick(ev.latlng); segmentMenu(ev.latlng); }).addTo(routeLayer); };
  for (let j = 1; j < r.coords.length; j++) {
    const c = seg[j] || 'R';
    if (c !== ch) { flush(); cur = [r.coords[j - 1]]; ch = c; }
    cur.push(r.coords[j]);
  }
  flush();
  for (const gp of r.gaps || []) L.polyline(gp, { color: '#0060de', weight: 3, dashArray: '2 8', interactive: false }).addTo(routeLayer);
}
// Appui sur un tronçon de l'itinéraire : l'éviter pour trouver un autre passage
function segmentMenu(ll) {
  const r = R.res; if (!r || r.error) return;
  const j = Math.max(1, nearestIdx(r.coords, ll.lat, ll.lng));
  const wid = r.ways && (r.ways[j] || r.ways[j + 1]);
  const ch = (r.seg || '')[j] || 'R';
  const nom = { R: 'Route', v: 'Chemin probablement autorisé', o: 'Chemin incertain', r: 'Voie probablement interdite' }[ch];
  const w = wid && ways.get(wid);
  openSheet('<h2>' + esc(nom) + X + '</h2>' + (w && w.tags.name ? '<p>' + esc(w.tags.name) + '</p>' : '') +
    '<p class="small">Tu préfères passer ailleurs ? L\'itinéraire est recalculé sans ce tronçon.</p>' +
    '<button class="pri" id="sgAvoid" style="width:100%"' + (wid ? '' : ' disabled') + '>Éviter ce tronçon</button>' +
    '<button id="sgVia" style="width:100%;margin-top:8px">Choisir un chemin à la place (toucher la carte)</button>' +
    '<div class="row" style="margin-top:8px">' + svBtn(ll.lat, ll.lng, routeBearing(r, j)) + '</div>' +
    (wid ? '' : '<p class="small">Recalcule l\'itinéraire pour pouvoir éviter un tronçon.</p>'));
  $('#sgAvoid').onclick = () => { R.avoid.add(wid); computeRoute(); };
  $('#sgVia').onclick = () => { R.avoid.add(wid); pick = { kind: 'via' }; $('#sheet').classList.remove('open'); toast('Touche le chemin par lequel tu veux passer', 4000); };
}
function routeNote(r) {
  if (!r || r.error) return '';
  const out = [];
  if (r.level === 1) out.push('Pas de passage par les seuls chemins verts et routes : l\'itinéraire emprunte des chemins incertains (pointillés orange).');
  if (r.level === 2 && r.share.rouge > 0) out.push('Attention : aucun passage autorisé trouvé. L\'itinéraire emprunte ' + fmtD(r.share.rouge) + ' de voie probablement interdite (pointillés rouges). Vérifie sur place ou déplace une étape.');
  if (r.maxSnap > 250) out.push('Un point est à ' + fmtD(r.maxSnap) + ' du chemin ou de la route le plus proche (trait pointillé fin).');
  return out.map(t => '<p class="note">' + esc(t) + '</p>').join('');
}
function gpxOf(coords, name) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="ROCCODURO" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>' + esc(name) + '</name></metadata><trk><name>' + esc(name) + '</name><trkseg>' +
    coords.map(c => '<trkpt lat="' + c[0].toFixed(6) + '" lon="' + c[1].toFixed(6) + '"/>').join('') + '</trkseg></trk></gpx>';
}
function fileName(n) { return (n || 'itineraire').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 _.-]+/g, ' ').trim().replace(/\s+/g, '-').slice(0, 60) || 'itineraire'; }
function exportGpx(rec) {
  const r = rec && rec.res ? rec.res : R.res; if (!r || r.error) return;
  const name = rec && rec.name ? rec.name : 'ROCCODURO ' + new Date().toLocaleDateString('fr-FR');
  shareFile(new File([gpxOf(r.coords, name)], fileName(name) + '.gpx', { type: 'application/gpx+xml' }));
}

// ---------- Itinéraires enregistrés ----------
function defaultName() {
  const d = new Date(), r = R.res;
  return 'Sortie du ' + d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) + (r ? ' – ' + fmtD(r.length) : '');
}
async function saveRoute(name, auto) {
  const r = R.res; if (!r || r.error) return null;
  const rec = {
    id: R.savedId || uid(), name: name || defaultName(), created_at: new Date().toISOString(), auto: !!auto,
    pts: R.ptsResolved, labels: R.pts.map(p => p ? (p.gps ? 'Ma position au départ' : p.label) : ''),
    res: { coords: r.coords.map(c => [Math.round(c[0] * 1e6) / 1e6, Math.round(c[1] * 1e6) / 1e6]), cum: r.cum, seg: r.seg, ways: r.ways, share: r.share, length: r.length, instructions: r.instructions, level: r.level, gaps: r.gaps, maxSnap: r.maxSnap }
  };
  await idb('routes', 'readwrite', st => st.put(rec));
  R.savedId = rec.id;
  if (auto) { // garde les 20 derniers itinéraires automatiques
    const all = ((await idb('routes', 'readonly', st => st.getAll())) || []).filter(x => x.auto).sort((a, b) => b.created_at.localeCompare(a.created_at));
    for (const x of all.slice(20)) await idb('routes', 'readwrite', st => st.delete(x.id));
  }
  return rec;
}
function openRoute(rec) {
  R.res = Object.assign({}, rec.res); R.graph = null; R.ptsResolved = rec.pts; R.savedId = rec.id;
  R.pts = rec.pts.map((p, i) => ({ lat: p[0], lon: p[1], label: rec.labels[i] || (i === 0 ? 'Départ' : 'Point') }));
  drawPoints(); drawRoute();
  map.fitBounds(L.latLngBounds(R.res.coords), { paddingTopLeft: [20, 80], paddingBottomRight: [20, 320] });
  routePanel();
}
async function savedPanel() {
  const all = ((await idb('routes', 'readonly', st => st.getAll())) || []).sort((a, b) => (a.auto - b.auto) || b.created_at.localeCompare(a.created_at));
  const item = rec => {
    const L0 = rec.res.length || 1, off = Math.round((rec.res.share.vert + rec.res.share.orange) / L0 * 100);
    return '<div class="saved"><button class="sv-open" data-id="' + esc(rec.id) + '"><b>' + esc(rec.name) + '</b><span class="small">' + new Date(rec.created_at).toLocaleDateString('fr-FR') + ' · ' + fmtD(rec.res.length) + ' · ' + off + ' % de chemins</span></button>' +
      '<button class="sv-gpx" data-id="' + esc(rec.id) + '" aria-label="Exporter en GPX">GPX</button><button class="sv-del" data-id="' + esc(rec.id) + '" aria-label="Supprimer">✕</button></div>';
  };
  const named = all.filter(x => !x.auto), auto = all.filter(x => x.auto);
  openSheet('<h2>Mes itinéraires' + X + '</h2>' +
    (all.length ? '' : '<p class="small">Aucun itinéraire pour l\'instant. Calcule un itinéraire puis appuie sur « Enregistrer ». Ceux que tu suis en guidage sont aussi gardés automatiquement.</p>') +
    (named.length ? '<p class="lbl">Enregistrés</p>' + named.map(item).join('') : '') +
    (auto.length ? '<p class="lbl">Derniers guidages</p>' + auto.map(item).join('') : '') +
    '<button class="ghost" id="svBack" style="width:100%;margin-top:10px">Retour à l\'itinéraire</button>');
  const byId = id => all.find(x => x.id === id);
  document.querySelectorAll('.sv-open').forEach(b => b.onclick = () => openRoute(byId(b.dataset.id)));
  document.querySelectorAll('.sv-gpx').forEach(b => b.onclick = () => exportGpx(byId(b.dataset.id)));
  document.querySelectorAll('.sv-del').forEach(b => b.onclick = async () => {
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Sûr ?'; return; }
    await idb('routes', 'readwrite', st => st.delete(b.dataset.id));
    if (R.savedId === b.dataset.id) R.savedId = null;
    savedPanel();
  });
  $('#svBack').onclick = routePanel;
}
function saveForm() {
  openSheet('<h2>Sauvegarder l\'itinéraire' + X + '</h2><label for="svN">Nom de l\'itinéraire</label><input type="text" id="svN" maxlength="60" value="' + esc(defaultName()) + '">' +
    '<button class="pri" id="svOk" style="width:100%;margin-top:12px">Enregistrer</button>');
  $('#svOk').onclick = async () => { await saveRoute($('#svN').value.trim(), false); toast('Itinéraire sauvegardé : retrouve-le dans « Mes itinéraires »', 3500); routePanel(); };
}
async function shareFile(f) {
  try { if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: f.name }); return; } } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

// ---------- Navigation en temps réel ----------
const NAV = { on: false, idx: 0, along: 0, off: 0, said: {}, wake: null, wpAlong: [], lastReroute: 0 };
const ARROWS = {
  droite: 'M7 20v-7a4 4 0 0 1 4-4h8m-4-4 4 4-4 4', gauche: 'M17 20v-7a4 4 0 0 0-4-4H5m4-4-4 4 4 4',
  'leger-droite': 'M9 21v-7l8-8m-6 0h6v6', 'leger-gauche': 'M15 21v-7L7 6m6 0H7v6',
  demi: 'M8 21V10a4 4 0 0 1 8 0v6m-4-3 4 4 4-4', depart: 'M12 20V4m-6 6 6-6 6 6', arrivee: 'M6 21V4h12l-2 4 2 4H6', droit: 'M12 20V4m-6 6 6-6 6 6'
};
function say(t) {
  if (!S.voice || !window.speechSynthesis) return;
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = 'fr-FR'; u.rate = 1.05; speechSynthesis.speak(u); } catch (e) {}
}
function wpAlongs(r, pts) {
  const out = []; let from = 0;
  for (let k = 1; k < pts.length; k++) {
    let best = from, bd = Infinity;
    for (let j = from; j < r.coords.length; j++) { const d = Core.dist(pts[k][0], pts[k][1], r.coords[j][0], r.coords[j][1]); if (d < bd) { bd = d; best = j; } }
    out.push(r.cum[best]); from = best;
  }
  return out;
}
async function startNav() {
  if (!R.res || R.res.error) return;
  if (!R.savedId) saveRoute('Guidage du ' + new Date().toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + ' – ' + fmtD(R.res.length), true).catch(() => {});
  say('Guidage démarré'); // débloque la voix (geste utilisateur requis sur iPhone)
  NAV.on = true; NAV.z = null; restyle(); drawRoute(); NAV.idx = 0; NAV.along = 0; NAV.off = 0; NAV.said = {}; NAV.wpAlong = wpAlongs(R.res, R.ptsResolved);
  closeSheet(); document.body.classList.add('navon'); try { setView3d(S.nav3d === true); } catch (e) { console.warn(e); } $('#nav').classList.add('on'); $('#bar').style.display = 'none'; $('#top').style.display = 'none'; $('#legend').style.display = 'none';
  follow = true; startWatch();
  try { if (navigator.wakeLock) { NAV.wake = await navigator.wakeLock.request('screen'); } } catch (e) {}
  keepAwake(true); startBgGps(); // appli native : le guidage continue écran verrouillé
  if (me) navUpdate();
}
document.addEventListener('visibilitychange', async () => { if (NAV.on && document.visibilityState === 'visible' && navigator.wakeLock) { try { NAV.wake = await navigator.wakeLock.request('screen'); } catch (e) {} } });
function stopNav() { // l'itinéraire terminé disparaît de la carte (il reste dans « Mes itinéraires »)
  NAV.on = false; showRecenter(false); setView3d(false); ANIM.pos = null; ANIM.last = 0; ANIM.pad = 0; R.res = null; R.pts = [{ gps: true, label: 'Ma position' }, null]; R.avoid.clear(); restyle(); drawRoute(); drawPoints(); document.body.classList.remove('navon'); $('#nav').classList.remove('on'); $('#bar').style.display = ''; $('#top').style.display = ''; $('#legend').style.display = '';
  try { NAV.wake && NAV.wake.release(); } catch (e) {} NAV.wake = null;
  keepAwake(false); stopBgGps();
  if (window.speechSynthesis) speechSynthesis.cancel();
}
$('#navStop').onclick = stopNav;
// Vue en perspective « GPS voiture » : la carte tourne dans le sens de marche et s'incline vers l'horizon
function setView3d(on) {
  document.body.classList.toggle('nav3d', !!on);
  const btn = $('#navView'); if (btn) btn.textContent = on ? 'Vue 2D' : 'Vue 3D';
  setBase(S.base); // en 3D, images normales (moins lourdes)
  setRelief(!!on && S.relief !== false);
  if (!on) NAV.rot = 0;
  if (NAV.on) navKick();
  else map.ml.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 500 });
}
// ---------- Relief 3D, ombrage des pentes et ciel ----------
const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
function setRelief(on) {
  const ml = map.ml;
  const go = () => {
    if (on && !ml.getSource('dem')) {
      ml.addSource('dem', { type: 'raster-dem', tiles: [DEM_URL], encoding: 'terrarium', tileSize: 256, maxzoom: 14, attribution: 'Relief © Mapzen, AWS Terrain Tiles' });
      ml.addSource('dem-hs', { type: 'raster-dem', tiles: [DEM_URL], encoding: 'terrarium', tileSize: 256, maxzoom: 14 });
      map._addLayer({ id: 'relief-ombre', type: 'hillshade', source: 'dem-hs', paint: { 'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#2a2a22', 'hillshade-highlight-color': '#fffbe6', 'hillshade-illumination-anchor': 'map' } }, 500);
    }
    if (ml.getLayer('relief-ombre')) ml.setLayoutProperty('relief-ombre', 'visibility', on ? 'visible' : 'none');
    try { ml.setTerrain(on ? { source: 'dem', exaggeration: 1.8 } : null); } catch (e) { console.warn(e); }
  };
  if (ml.isStyleLoaded()) go(); else ml.once('load', go);
}
{ // ciel clair et brume à l'horizon (visible quand la carte est inclinée)
  const sky = () => { try { map.ml.setSky({ 'sky-color': '#7fb8ec', 'horizon-color': '#dcecf8', 'fog-color': '#e8f0f4', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.55, 'atmosphere-blend': 0 }); } catch (e) {} };
  if (map.ml.isStyleLoaded()) sky(); else map.ml.once('load', sky);
}
// ---------- Caméra du guidage : mouvement continu entre deux positions GPS ----------
// La position GPS arrive environ une fois par seconde : on fait glisser la flèche et la carte
// pendant cet intervalle au lieu d'avancer par sauts. Le cap, le zoom et l'inclinaison suivent en douceur.
const ANIM = { pos: null, from: null, to: null, t0: 0, dur: 1000, last: 0, raf: null, pad: 0 };
function navTarget() {
  if (!me) return;
  const now = performance.now();
  ANIM.from = ANIM.pos || [me.lon, me.lat]; ANIM.to = [me.lon, me.lat]; ANIM.t0 = now;
  ANIM.dur = ANIM.last ? Math.max(300, Math.min(1500, now - ANIM.last)) : 600; ANIM.last = now;
  navKick();
}
function navKick() { if (!ANIM.raf) { ANIM.tf = 0; ANIM.raf = requestAnimationFrame(navFrame); } }
function speedZoom(v3) { // plus on roule vite, plus on voit loin
  const v = (me && me.speed > 0 ? me.speed : 0) * 3.6;
  const z = v < 15 ? 17 : v < 35 ? 16.3 : v < 60 ? 15.7 : 15.2;
  return v3 ? z - 0.6 : z;
}
function navFrame(now) {
  ANIM.raf = null;
  if (!NAV.on || !me) { ANIM.pos = null; ANIM.last = 0; return; }
  const ml = map.ml, v3 = document.body.classList.contains('nav3d');
  let moving = false;
  if (ANIM.to) {
    const k = Math.min(1, (now - ANIM.t0) / ANIM.dur);
    ANIM.pos = [ANIM.from[0] + (ANIM.to[0] - ANIM.from[0]) * k, ANIM.from[1] + (ANIM.to[1] - ANIM.from[1]) * k];
    if (k < 1) moving = true;
    const ll = [ANIM.pos[1], ANIM.pos[0]];
    if (meMk) meMk.setLatLng(ll); if (meAcc) meAcc.setLatLng(ll);
  }
  if (follow && ANIM.pos) {
    const tb = v3 ? (NAV.rot || 0) : 0, cb = ml.getBearing(), db = ((tb - cb) % 360 + 540) % 360 - 180;
    const tz = NAV.z || speedZoom(v3), cz = ml.getZoom(), tp = v3 ? 66 : 0, cp = ml.getPitch();
    const tpad = v3 ? Math.round(innerHeight * 0.38) : Math.round(innerHeight * 0.12);
    const dt = ANIM.tf ? Math.min(0.25, (now - ANIM.tf) / 1000) : 0.016; ANIM.tf = now;
    const f = 1 - Math.exp(-dt / 0.35); // lissage indépendant de la fluidité du téléphone
    ANIM.pad += (tpad - ANIM.pad) * f;
    ml.jumpTo({ center: ANIM.pos, bearing: cb + db * f, zoom: cz + (tz - cz) * f, pitch: cp + (tp - cp) * f, padding: { top: ANIM.pad, bottom: 0, left: 0, right: 0 } });
    if (Math.abs(db) > 0.2 || Math.abs(tz - cz) > 0.01 || Math.abs(tp - cp) > 0.2 || Math.abs(tpad - ANIM.pad) > 1) moving = true;
  }
  if (moving) navKick();
}
function navCam() { navTarget(); }
// Zoom +/- et déplacement de la carte pendant le guidage (y compris en 3D)
const navZoom = () => NAV.z || (document.body.classList.contains('nav3d') ? 16 : 17);
function navZoomBy(d) {
  NAV.z = Math.max(12, Math.min(19, navZoom() + d));
  if (follow && me) navKick(); else map.setZoom(NAV.z);
}
$('#nzIn').onclick = () => navZoomBy(1);
$('#nzOut').onclick = () => navZoomBy(-1);
let recT;
function showRecenter(on) { $('#nzRe').style.display = on ? 'grid' : 'none'; clearTimeout(recT); if (on) recT = setTimeout(recenter, 20000); }
function recenter() { follow = true; showRecenter(false); navKick(); }
$('#nzRe').onclick = recenter;
map.on('dragstart', () => { if (NAV.on) showRecenter(true); });
$('#navView').onclick = () => { S.nav3d = !document.body.classList.contains('nav3d'); saveS(); setView3d(S.nav3d); if (me) navUpdate(); };
function routeBearing(r, idx) { // sens du tracé 25 m devant la position
  const a = r.coords[Math.min(idx, r.coords.length - 1)]; let j = idx;
  while (j < r.coords.length - 1 && r.cum[j] - r.cum[idx] < 25) j++;
  const b = r.coords[j]; return a && b && (a[0] !== b[0] || a[1] !== b[1]) ? Core.bearing(a[0], a[1], b[0], b[1]) : null;
}
function turnMap(h) {
  if (h == null || !document.body.classList.contains('nav3d')) return;
  NAV.rot = h; navKick();
  if (meMk) meMk.setIcon(meIcon(0)); // la flèche pointe toujours vers le haut : c'est la carte qui tourne
}
$('#navRep').onclick = () => { if (me) reportForm(me.lat, me.lon); };
async function navUpdate() {
  const r = R.res; if (!r || r.error || !me) return;
  const loc = Core.locate(r.coords, r.cum, me.lat, me.lon, NAV.idx);
  if (loc.d < 60 || NAV.along === 0) { NAV.idx = loc.idx; NAV.along = loc.along; }
  // Hors itinéraire ?
  if (loc.d > 45 && (me.acc || 0) < 40) NAV.off++; else NAV.off = 0;
  if (NAV.off >= 3 && Date.now() - NAV.lastReroute > 15000) {
    NAV.lastReroute = Date.now(); NAV.off = 0;
    const rest = R.ptsResolved.slice(1).filter((p, k) => NAV.wpAlong[k] > NAV.along + 30);
    if (!rest.length) rest.push(R.ptsResolved[R.ptsResolved.length - 1]);
    const pts = [[me.lat, me.lon]].concat(rest);
    say('Recalcul');
    $('#navText').textContent = 'Recalcul de l\'itinéraire…';
    try {
      const { r: nr, g } = await routeWithFallback(pts);
      if (!nr.error) { R.res = nr; R.graph = g; R.ptsResolved = pts; NAV.idx = 0; NAV.along = 0; NAV.said = {}; NAV.wpAlong = wpAlongs(nr, pts); drawRoute(); return navUpdate(); }
      $('#navText').textContent = nr.error;
    } catch (e) { $('#navText').textContent = e.message; }
    return;
  }
  turnMap(loc.d < 40 ? routeBearing(r, NAV.idx) : me.h);
  const left = Math.max(0, r.length - NAV.along);
  const next = r.instructions.find(i => i.at > NAV.along + 3) || r.instructions[r.instructions.length - 1];
  const dn = Math.max(0, next.at - NAV.along);
  $('#navArrow').innerHTML = '<svg class="i" viewBox="0 0 24 24"><path d="' + (ARROWS[next.type] || ARROWS.droit) + '"/></svg>';
  $('#navDist').textContent = fmtD(dn);
  $('#navText').textContent = next.text;
  $('#navLeft').textContent = fmtD(left);
  const sp = me.speed != null && !isNaN(me.speed) ? me.speed * 3.6 : null;
  $('#navSpeed').textContent = sp != null ? Math.round(sp) : '–';
  const eta = new Date(Date.now() + left / (Math.max(sp || 0, 20) / 3.6) * 1000);
  $('#navEta').textContent = eta.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const key = next.at.toFixed(0);
  if (next.type === 'arrivee' && left < 30) { if (!NAV.said.end) { NAV.said.end = 1; say('Vous êtes arrivé'); } }
  else if (dn < 45 && !NAV.said[key + 'n']) { NAV.said[key + 'n'] = 1; say(next.text); }
  else if (dn < 250 && dn > 120 && !NAV.said[key + 'f']) { NAV.said[key + 'f'] = 1; say('Dans ' + Math.round(dn / 50) * 50 + ' mètres, ' + next.text.charAt(0).toLowerCase() + next.text.slice(1)); }
  const ch = (r.seg || '')[Math.min((r.seg || '').length - 1, NAV.idx + 1)];
  { // entrée en forêt publique : prévenir une fois par forêt
    const wid = r.ways && (r.ways[NAV.idx + 1] || r.ways[NAV.idx]); const w = wid && ways.get(wid);
    const f = w && w.tags._f ? w.tags._fn || 'forêt publique' : null;
    if (f && NAV.forest !== f) say(w.tags._f === 'D' ? 'Attention, forêt domaniale' : 'Attention, forêt publique : vérifie les panneaux');
    NAV.forest = f;
  }
  const wn = $('#navWarn');
  wn.style.display = ch === 'o' || ch === 'r' ? 'block' : 'none';
  const chip = $('#navType'); if (chip) { chip.textContent = { R: 'Route', v: 'Chemin autorisé probable', o: 'Chemin incertain', r: 'Voie probablement interdite' }[ch] || 'Route'; chip.style.background = (ch || 'R') === 'R' ? '#0060de' : SEGCOL[ch]; chip.style.color = '#fff'; }
  wn.textContent = ch === 'r' ? 'Voie probablement interdite : vérifie la signalisation' : 'Tu roules sur un chemin au statut incertain';
  wn.style.background = ch === 'r' ? '#d6332a' : '#f08c00'; wn.style.color = ch === 'r' ? '#fff' : '#1a1a1a';
}

// ---------- Signaler ----------
$('#bReport').onclick = () => {
  openSheet('<h2>Signaler' + X + '</h2><p>Une barrière, un panneau d\'interdiction, un chemin vérifié ouvert ? Ton signalement corrige la carte et le calcul d\'itinéraire.</p>' +
    '<div class="row"><button class="pri" id="rpGps">À ma position</button><button id="rpMap">Toucher la carte</button></div>' +
    '<p class="small">' + reports.length + ' signalement(s) chargé(s). ' + (sbOn() ? 'Partage activé.' : 'Partage non configuré (voir Réglages).') + '</p>');
  $('#rpGps').onclick = async () => { try { const p = await getPos(); reportForm(p.lat, p.lon); } catch (e) { toast(e.message); } };
  $('#rpMap').onclick = () => { pick = { kind: 'report' }; $('#sheet').classList.remove('open'); toast('Touche la carte à l\'endroit concerné', 4000); };
};

// ---------- Départements (fichiers préparés chaque semaine, sans serveur OSM) ----------
const DEPS = { idx: null };
const depsInstalled = () => S.deps || {};
async function depIndex(force) {
  if (DEPS.idx && !force) return DEPS.idx;
  try { const r = await fetch('data/index.json', { cache: 'no-cache' }); if (r.ok) DEPS.idx = await r.json(); } catch (e) {}
  return DEPS.idx;
}
async function fetchWithProgress(url, onProg) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error('Fichier indisponible (' + r.status + ')');
  if (!r.body || !r.body.getReader) return r.json();
  const rd = r.body.getReader(); const parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; onProg && onProg(n); }
  const all = new Uint8Array(n); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  return JSON.parse(new TextDecoder().decode(all));
}
// Chaque case est un petit fichier rangé dans le cache du navigateur (fiable sur iPhone, contrairement à une grosse base)
const DEPCACHE = 'rcd-deps';
let depCells = null;
function depCellSet() { if (!depCells) depCells = new Set(Object.values(depsInstalled()).flatMap(x => x.cells || [])); return depCells; }
const cellUrl = k => new URL('data/c/' + k + '.json', document.baseURI).href;
function ingestCompact(k, d) {
  const w = d.w.map(([i, t, n, enc]) => { const g = new Array(enc.length); let a = 0, b = 0; for (let q = 0; q < enc.length; q += 2) { a += enc[q]; b += enc[q + 1]; g[q] = a / 1e6; g[q + 1] = b / 1e6; } return { i, t, n, g }; });
  ingest(k, { t: Date.parse(d.date) || Date.now(), w, b: d.b.map(([i, la, lo, t]) => ({ i, la, lo, t })), p: d.p || [] });
}
async function loadDepCell(k) {
  let c; try { c = await caches.open(DEPCACHE); } catch (e) {}
  let r = c ? await c.match(cellUrl(k)) : null;
  if (!r && navigator.onLine) { // effacé par le téléphone : on le reprend sur le site
    const v = (Object.values(depsInstalled()).find(x => (x.cells || []).includes(k)) || {}).date || '';
    const net = await fetch(cellUrl(k) + '?v=' + v);
    if (net.ok) { if (c) await c.put(cellUrl(k), net.clone()); r = net; }
  }
  if (!r) return false;
  ingestCompact(k, await r.json());
  return true;
}
async function installDep(code, onProg) {
  const idx = await depIndex(true);
  const d = idx && idx.deps.find(x => x.code === code);
  if (!d) throw new Error('Département introuvable');
  if (idx.dlat !== DLAT || idx.dlon !== DLON) throw new Error('Format de données incompatible : recharge l\'appli');
  const c = await caches.open(DEPCACHE);
  let done = 0, i = 0, fail = 0;
  const worker = async () => {
    while (i < d.cells.length) {
      const k = d.cells[i++];
      for (let a = 0; a < 3; a++) {
        try { const r = await fetch(cellUrl(k) + '?v=' + d.date); if (r.ok) { await c.put(cellUrl(k), r); break; } } catch (e) {}
        if (a === 2) fail++; else await sleep(1000 * (a + 1));
      }
      done++; onProg && onProg(done, d.cells.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (fail) throw new Error(fail + ' morceau(x) n\'ont pas pu être téléchargés : réessaie');
  S.deps = Object.assign({}, depsInstalled(), { [code]: { nom: d.nom, date: d.date, fp: depFp(d), cells: d.cells } }); saveS();
  depCells = null;
  for (const k of d.cells) cells.delete(k); // seront relus depuis les nouveaux fichiers
  graphCache = null;
  return d;
}
const depFp = d => d.date + '|' + d.bytes + '|' + d.ways; // change dès que les données changent
function resetDrawing() {
  chemins.clearLayers(); drawn.clear(); barrierLayer.clearLayers(); drawnB.clear();
  for (const t in poiLayers) poiLayers[t].clearLayers(); drawnP.clear();
}
async function removeDep(code) {
  const inst = Object.assign({}, depsInstalled()); const me = inst[code]; if (!me) return;
  delete inst[code];
  const keep = new Set(Object.values(inst).flatMap(x => x.cells || []));
  try { const c = await caches.open(DEPCACHE); for (const k of me.cells) if (!keep.has(k)) await c.delete(cellUrl(k)); } catch (e) {}
  for (const k of me.cells) if (!keep.has(k)) cells.delete(k);
  S.deps = inst; saveS(); depCells = null; graphCache = null;
}
async function depsPanel(msg) {
  const idx = await depIndex(true);
  const inst = depsInstalled();
  let est = '';
  try { const q = await navigator.storage.estimate(); est = 'Espace utilisé sur ce téléphone : ' + (q.usage / 1048576).toFixed(0) + ' Mo'; } catch (e) {}
  const list = idx ? idx.deps : [];
  const row = d => {
    const i = inst[d.code], upd = i && i.fp !== depFp(d);
    const st = !i ? 'Non téléchargé · ' + (d.gz / 1048576).toFixed(1).replace('.', ',') + ' Mo' : upd ? 'Mise à jour disponible (' + esc(d.date) + ')' : 'Téléchargé · à jour du ' + new Date(i.date).toLocaleDateString('fr-FR');
    return '<div class="saved"><div class="sv-open" style="cursor:default"><b>' + esc(d.code) + ' – ' + esc(d.nom) + '</b><span class="small" id="dst' + esc(d.code) + '">' + st + '</span></div>' +
      (!i || upd ? '<button class="pri" data-dl="' + esc(d.code) + '">' + (upd ? 'Mettre à jour' : 'Télécharger') + '</button>' : '<button disabled>✓</button>') +
      (i ? '<button data-rm="' + esc(d.code) + '" aria-label="Supprimer">✕</button>' : '<span></span>') + '</div>';
  };
  openSheet('<h2>Mes départements' + X + '</h2>' + (msg ? '<p>' + esc(msg) + '</p>' : '') +
    '<p class="small">Télécharge une fois les chemins de tes départements : ensuite tout marche sur le téléphone, sans réseau et sans attendre de serveur. Les données sont mises à jour chaque semaine.</p>' +
    (list.length ? list.map(row).join('') : '<p class="note">Liste des départements indisponible' + (navigator.onLine ? '' : ' hors ligne') + '.</p>') +
    '<p class="small">' + esc(est) + '</p><hr>' +
    '<details><summary>Autre zone (serveur OpenStreetMap, moins fiable)</summary><p class="small">Pour une zone hors de ces départements, l\'appli charge les chemins à la demande depuis le serveur public OpenStreetMap.</p><button id="dCustom" style="width:100%">Télécharger une zone autour d\'un point</button></details>' +
    '<button id="dTiles" style="width:100%;margin-top:10px">Garder le fond de carte de l\'écran actuel</button>');
  document.querySelectorAll('[data-dl]').forEach(b => b.onclick = async () => {
    const code = b.dataset.dl; const lab = $('#dst' + code);
    document.querySelectorAll('[data-dl],[data-rm]').forEach(x => x.disabled = true);
    try {
      try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {}
      await installDep(code, (n, t) => { if (lab) lab.textContent = 'Téléchargement… ' + Math.round(n / t * 100) + ' %'; });
      toast(code + ' prêt, même sans réseau'); resetDrawing(); refreshView();
    } catch (e) { toast(e.message || 'Échec du téléchargement', 4000); }
    depsPanel();
  });
  document.querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => {
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Sûr ?'; return; }
    await removeDep(b.dataset.rm); toast('Département supprimé du téléphone'); depsPanel();
  });
  $('#dCustom').onclick = offlinePanel;
  $('#dTiles').onclick = () => { const bb = map.getBounds(); cacheTiles(tilesInBounds(bb, map.getZoom(), Math.min(17, map.getZoom() + 3))); };
}
// Premier lancement : télécharge tout seul le département où l'on se trouve (et ses voisins si on est près d'une limite).
// Ensuite, seuls les départements dont les données ont changé sont retéléchargés (checkDepUpdates).
let autoDepsBusy = false;
async function autoFirstDeps(idx) {
  if (autoDepsBusy || Object.keys(depsInstalled()).length || !navigator.onLine) return;
  autoDepsBusy = true;
  try {
    idx = idx || await depIndex(true); if (!idx || !idx.deps.length) return;
    let la, lo;
    try { const m = await Promise.race([getPos(), sleep(10000).then(() => null)]); if (m) { la = m.lat; lo = m.lon; } } catch (e) {}
    if (la == null) { const c = map.getCenter(); la = c.lat; lo = c.lng; }
    const near = new Set(keysFor(la - 0.06, lo - 0.09, la + 0.06, lo + 0.09)), here = cellKey(la, lo);
    let pickd = idx.deps.filter(d => d.cells.some(k => near.has(k)));
    pickd.sort((x, y) => (y.cells.includes(here) ? 1 : 0) - (x.cells.includes(here) ? 1 : 0));
    pickd = pickd.slice(0, 3);
    if (!pickd.length) { depsPanel('Ta position est en dehors des départements disponibles : choisis-en un, ou utilise « Autre zone ».'); return; }
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {}
    for (const d of pickd) {
      try { await installDep(d.code, (n, t) => toast('Téléchargement des chemins : ' + d.nom + ' ' + Math.round(n / t * 100) + ' %', 0)); }
      catch (e) { toast('Téléchargement interrompu (' + d.nom + '), nouvel essai au prochain lancement', 4000); return; }
    }
    hideToast(); toast('Chemins prêts, même sans réseau : ' + pickd.map(d => d.nom).join(', '), 3500); resetDrawing(); refreshView();
  } finally { autoDepsBusy = false; }
}
async function checkDepUpdates() {
  if (!navigator.onLine) return;
  const idx = await depIndex(true); if (!idx) return;
  const inst = depsInstalled();
  if (!Object.keys(inst).length) { if (S.profile) autoFirstDeps(idx); return; } // sinon : lancé après la création du profil
  const upd = idx.deps.filter(d => inst[d.code] && inst[d.code].fp !== depFp(d));
  // mise à jour automatique des départements déjà installés (nouvelles données de la semaine ou nouveautés de l'appli)
  for (const d of upd) {
    try { await installDep(d.code, (n, t) => toast('Mise à jour des chemins du ' + d.code + ' : ' + Math.round(n / t * 100) + ' %', 0)); }
    catch (e) { toast('Mise à jour du ' + d.code + ' interrompue, nouvel essai au prochain lancement', 4000); return; }
  }
  if (upd.length) { hideToast(); toast('Chemins à jour (' + upd.map(d => d.code).join(', ') + ')', 2500); resetDrawing(); refreshView(); }
}

// ---------- Hors ligne ----------
const OFF = { stop: false, busy: false };
function zoneKeys() {
  const [cl, co] = S.zoneCenter || HOME;
  const r = S.radius, dla = r / 111, dlo = r / (111 * Math.cos(cl * Math.PI / 180));
  return keysFor(cl - dla, co - dlo, cl + dla, co + dlo).filter(k => {
    const [s, w, n, e] = cellBox(k);
    const la = Math.max(s, Math.min(cl, n)), lo = Math.max(w, Math.min(co, e));
    return Core.dist(cl, co, la, lo) <= r * 1000;
  });
}
async function offlinePanel() {
  const keys = zoneKeys();
  const have = (await idb('cells', 'readonly', st => st.getAllKeys())) || [];
  const hs = new Set(have.map(String));
  const n = keys.filter(k => hs.has(k)).length;
  let est = '';
  try { const q = await navigator.storage.estimate(); est = 'Espace utilisé : ' + (q.usage / 1048576).toFixed(0) + ' Mo'; } catch (e) {}
  const zc = S.zoneCenter ? 'centre choisi sur la carte' : 'autour d\'Ablis';
  openSheet('<h2>Hors ligne' + X + '</h2>' +
    '<p>Télécharge les chemins (avec leur statut) pour calculer et suivre des itinéraires sans réseau.</p>' +
    '<label for="oR">Zone ' + zc + ' : rayon <b id="oRL">' + S.radius + ' km</b> (≈ 1 h de route à 45 km)</label><input type="range" id="oR" min="10" max="70" step="5" value="' + S.radius + '">' +
    '<div class="prog"><span id="oP" style="width:' + (keys.length ? n / keys.length * 100 : 0) + '%"></span></div>' +
    '<div class="small" id="oS">' + n + ' / ' + keys.length + ' cases téléchargées. ' + esc(est) + '</div>' +
    '<div class="row" style="margin-top:10px"><button class="pri" id="oGo">' + (n && n < keys.length ? 'Reprendre' : n ? 'Mettre à jour' : 'Télécharger la zone') + '</button><button id="oStop">Arrêter</button></div>' +
    '<div class="row" style="margin-top:8px"><button class="ghost" id="oHere">Centrer la zone ici</button><button class="ghost" id="oHome">Centrer sur Ablis</button></div><hr>' +
    '<p><b>Fonds de carte</b><br><span class="small">Les fonds IGN/OSM ne sont gardés que pour les secteurs vus ou préparés. Prépare un itinéraire (bouton « Préparer hors ligne ») ou l\'écran actuel.</span></p>' +
    '<button id="oTiles" style="width:100%">Garder le fond de carte de l\'écran actuel</button><hr>' +
    '<button class="danger" id="oClear" style="width:100%">Effacer les données hors ligne</button><button class="ghost" id="oBack" style="width:100%;margin-top:8px">Retour à mes départements</button>');
  $('#oR').oninput = e => { S.radius = +e.target.value; $('#oRL').textContent = S.radius + ' km'; saveS(); };
  $('#oR').onchange = offlinePanel;
  $('#oHere').onclick = () => { const c = map.getCenter(); S.zoneCenter = [c.lat, c.lng]; saveS(); offlinePanel(); };
  $('#oHome').onclick = () => { S.zoneCenter = null; saveS(); offlinePanel(); };
  $('#oStop').onclick = () => { OFF.stop = true; };
  $('#oBack').onclick = () => depsPanel();
  $('#oGo').onclick = async () => {
    if (OFF.busy) return; OFF.busy = true; OFF.stop = false;
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {}
    const update = n === keys.length && n > 0;
    const todo = update ? keys : keys.filter(k => !hs.has(k));
    let done = 0, fail = 0, i = 0;
    const tick = () => { const el = $('#oP'), s = $('#oS'); if (el) el.style.width = ((update ? 0 : n) + done) / keys.length * 100 + '%'; if (s) s.textContent = ((update ? 0 : n) + done) + ' / ' + keys.length + ' cases' + (fail ? ' · ' + fail + ' échec(s), relance pour réessayer' : '') + '…'; };
    const worker = async () => { while (i < todo.length && !OFF.stop) { const k = todo[i++]; const ok = await loadCell(k, update); if (!ok) fail++; done++; tick(); } };
    await worker();
    OFF.busy = false;
    toast(OFF.stop ? 'Téléchargement arrêté' : fail ? 'Terminé avec ' + fail + ' échec(s) : relance' : 'Zone prête hors ligne');
    graphCache = null; refreshView();
    if ($('#oS')) offlinePanel();
  };
  $('#oTiles').onclick = () => { const b = map.getBounds(); cacheTiles(tilesInBounds(b, map.getZoom(), Math.min(17, map.getZoom() + 3))); };
  $('#oClear').onclick = async () => {
    await idb('cells', 'readwrite', st => st.clear());
    try { await caches.delete('rcd-tiles'); } catch (e) {}
    try { await caches.delete('rcd-deps'); } catch (e) {}
    S.deps = {}; saveS(); cells.clear(); depCells = null; graphCache = null;
    toast('Données hors ligne effacées'); offlinePanel();
  };
}

function tileUrl(x, y, z) {
  const b = BASES[S.base];
  return b.url.replace('{s}', 'abc'[(x + y) % 3]).replace('{z}', z).replace('{x}', x).replace('{y}', y);
}
function tilesInBounds(b, z0, z1) {
  const out = [];
  for (let z = z0; z <= z1; z++) {
    const p1 = map.project(b.getNorthWest(), z).divideBy(256).floor(), p2 = map.project(b.getSouthEast(), z).divideBy(256).floor();
    for (let x = p1.x; x <= p2.x; x++) for (let y = p1.y; y <= p2.y; y++) out.push(tileUrl(x, y, z));
  }
  return out;
}
function tilesAlongRoute(r) {
  const set = new Set();
  for (let z = 12; z <= 16; z++) {
    const buf = z >= 15 ? 1 : 0;
    for (let j = 0; j < r.coords.length; j += 1) {
      const p = map.project(L.latLng(r.coords[j]), z).divideBy(256).floor();
      for (let dx = -buf; dx <= buf; dx++) for (let dy = -buf; dy <= buf; dy++) set.add(tileUrl(p.x + dx, p.y + dy, z));
    }
  }
  return [...set];
}
async function cacheTiles(urls) {
  if (urls.length > 4000) { toast('Zone trop grande (' + urls.length + ' tuiles) : zoome davantage', 3500); return; }
  let c; try { c = await caches.open('rcd-tiles'); } catch (e) { toast('Stockage indisponible sur ce navigateur'); return; }
  let done = 0, fail = 0, i = 0;
  const worker = async () => {
    while (i < urls.length) {
      const u = urls[i++];
      try { if (!(await c.match(u))) { const r = await fetch(u, { mode: 'cors' }); if (r.ok) await c.put(u, r); else fail++; } } catch (e) { fail++; }
      done++; if (done % 20 === 0) toast('Fond de carte : ' + done + ' / ' + urls.length, 0);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  toast('Fond de carte gardé (' + (done - fail) + ' tuiles)' + (fail ? ', ' + fail + ' échecs' : ''), 3500);
}
async function prepRouteOffline() {
  const r = R.res; if (!r || r.error) return;
  await cacheTiles(tilesAlongRoute(r));
}

// ---------- Réglages ----------
$('#bSettings').onclick = settingsPanel;
function settingsPanel() {
  openSheet('<h2>Réglages' + X + '</h2>' +
    '<label>Apparence</label><div class="chips2" id="sTheme">' + [['sombre', 'Sombre'], ['clair', 'Clair'], ['auto', 'Comme le téléphone']].map(([k, l]) => '<button data-th="' + k + '"' + ((S.theme || 'clair') === k ? ' class="sel"' : '') + '>' + l + '</button>').join('') + '</div>' +
    '<button class="pri" id="sDeps" style="width:100%;margin-bottom:6px">Mes départements (cartes des chemins)</button>' +
    '<div class="toggle"><span>Guidage vocal</span><input type="checkbox" id="sV"' + (S.voice ? ' checked' : '') + '></div>' +
    '<div class="toggle"><span>Relief 3D pendant le guidage (désactive-le si le téléphone rame)</span><input type="checkbox" id="sRel"' + (S.relief !== false ? ' checked' : '') + '></div>' +
    '<div class="toggle"><span>Chemins colorés aussi dans les villes</span><input type="checkbox" id="sU"' + (S.showUrban ? ' checked' : '') + '></div>' +

    '<hr><p><b>Partager les signalements avec les autres motards</b><br><span class="small">Renseigne l\'adresse et la clé publique (anon) de la base Supabase du groupe. Voir le guide d\'installation fourni avec l\'appli.</span></p>' +
    '<label for="sU">Adresse du projet</label><input type="url" id="sU" placeholder="https://xxxx.supabase.co" value="' + esc(S.sbUrl) + '">' +
    '<label for="sK">Clé publique (anon)</label><input type="text" id="sK" value="' + esc(S.sbKey) + '">' +
    '<button id="sSync" style="width:100%;margin-top:10px">Enregistrer et synchroniser</button>' +
    '<div class="row" style="margin-top:8px"><button id="sExp">Exporter mes signalements</button><button id="sImp">Importer un fichier</button></div><input type="file" id="sFile" accept=".geojson,.json,application/json" hidden>' +
    '<hr><p><b>Street View dans l\'appli</b><br><span class="small">Avec une clé Google Maps (gratuite pour cet usage), Street View s\'affiche dans une bulle au lieu d\'ouvrir Google Maps.</span></p>' +
    '<label for="sG">Clé Google Maps</label><input type="text" id="sG" autocomplete="off" value="' + esc(S.gkey || '') + '" placeholder="AIza…">' +
    '<hr><div class="row"><span class="small">Version de l\'appli : ' + APP_VERSION + '</span><button id="sUpd">Rechercher une mise à jour</button></div>' +
    '<hr><p class="small"><b>Rappel :</b> la loi du 3 janvier 1991 (art. L362-1 du Code de l\'environnement) autorise les véhicules à moteur sur les routes et chemins ouverts à la circulation publique, et l\'interdit dans les espaces naturels hors de ces voies. Maires et préfets peuvent fermer des chemins par arrêté, et un propriétaire peut fermer une voie privée. Les couleurs de l\'appli sont une estimation : le panneau sur place fait foi.</p>' +
    '<p class="small">Chemins : © contributeurs OpenStreetMap (ODbL). Fonds : © IGN, OpenTopoMap, OSM.</p>');
  $('#sV').onchange = e => { S.voice = e.target.checked; saveS(); };
  $('#sUpd').onclick = () => checkAppUpdate(true);
  $('#sDeps').onclick = () => depsPanel();
  $('#sG').onchange = e => { S.gkey = e.target.value.trim(); saveS(); toast(S.gkey ? 'Street View s\'ouvrira dans l\'appli' : 'Street View s\'ouvrira dans Google Maps'); };
  document.querySelectorAll('[data-th]').forEach(b => b.onclick = () => { S.theme = b.dataset.th; saveS(); applyTheme(); document.querySelectorAll('[data-th]').forEach(x => x.classList.toggle('sel', x === b)); });
  $('#sRel').onchange = e => { S.relief = e.target.checked; saveS(); if (NAV.on && document.body.classList.contains('nav3d')) setRelief(S.relief); };
  $('#sU').onchange = e => { S.showUrban = e.target.checked; saveS(); restyle(); redrawBarriers(); };
  $('#sSync').onclick = () => { S.sbUrl = $('#sU').value.trim(); S.sbKey = $('#sK').value.trim(); saveS(); if (sbOn()) syncReports(true); else toast('Partage désactivé'); };
  $('#sExp').onclick = () => {
    const fc = { type: 'FeatureCollection', features: reports.map(r => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon, r.lat] }, properties: { id: r.id, type: r.type, comment: r.comment, author: r.author, created_at: r.created_at } })) };
    shareFile(new File([JSON.stringify(fc)], 'roccoduro-signalements.geojson', { type: 'application/geo+json' }));
  };
  $('#sImp').onclick = () => $('#sFile').click();
  $('#sFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const j = JSON.parse(await f.text()); let n = 0;
      const ids = new Set(reports.map(r => r.id));
      for (const ft of j.features || []) {
        const p = ft.properties || {}, c = ft.geometry && ft.geometry.coordinates;
        if (!c || !RTYPES[p.type] || ids.has(p.id)) continue;
        const r = { id: p.id || uid(), lat: +c[1], lon: +c[0], type: p.type, comment: String(p.comment || '').slice(0, 300), author: String(p.author || 'Import').slice(0, 30), created_at: p.created_at || new Date().toISOString(), imported: true, synced: true };
        reports.push(r); await saveReport(r); n++;
      }
      afterReportsChange(); toast(n + ' signalement(s) importé(s)');
    } catch (err) { toast('Fichier illisible'); }
  };
}

// ---------- Fonds de carte & légende ----------
$('#bLayers').onclick = () => {
  openSheet('<h2>Fond de carte' + X + '</h2>' + Object.entries(BASES).map(([k, b]) => '<button data-b="' + k + '" style="width:100%;margin-bottom:6px;text-align:left' + (S.base === k ? ';outline:3px solid #def503' : '') + '">' + esc(b.n) + '</button>').join('') +
    '<hr><p><b>Chemins colorés</b></p>' +
    '<div class="toggle"><span>Afficher aussi les chemins et rues dans les villes</span><input type="checkbox" id="tgU"' + (S.showUrban ? ' checked' : '') + '></div>' +
    '<hr><p><b>Sur la vue satellite</b></p>' +
    Object.entries(HYB).map(([k, h]) => '<div class="toggle"><span>' + esc(h.n) + '</span><input type="checkbox" data-h="' + k + '"' + ((S.hyb || {})[k] !== false ? ' checked' : '') + '></div>').join('') +
    '<hr><p><b>Points utiles</b></p>' +
    '<div class="toggle"><span>Mes endroits (spots enregistrés)</span><input type="checkbox" id="tgP"' + (S.showPlaces !== false ? ' checked' : '') + '></div>' +
    '<div class="toggle"><span>Stations-service</span><input type="checkbox" id="tgF"' + (S.poiFuel ? ' checked' : '') + '></div>' +
    '<div class="toggle"><span>Gendarmeries et police</span><input type="checkbox" id="tgG"' + (S.poiPolice ? ' checked' : '') + '></div>' +
    '<p class="small">Disponibles dans les départements téléchargés.</p>' +
    '<hr><p><b>Zones réglementées</b> <span class="small">(couches IGN, utiles pour repérer les forêts domaniales et réserves souvent fermées aux motos)</span></p>' +
    Object.entries(OVERS).map(([k, o]) => '<div class="toggle"><span>' + esc(o.n) + '</span><input type="checkbox" data-o="' + k + '"' + (overLayers[k] ? ' checked' : '') + '></div>').join(''));
  document.querySelectorAll('[data-b]').forEach(b => b.onclick = () => { setBase(b.dataset.b); $('#bLayers').click(); });
  document.querySelectorAll('[data-o]').forEach(c => c.onchange = () => setOver(c.dataset.o, c.checked));
  document.querySelectorAll('[data-h]').forEach(c => c.onchange = () => { S.hyb = Object.assign({}, S.hyb, { [c.dataset.h]: c.checked }); saveS(); drawHybrid(); });
  $('#tgF').onchange = e => { S.poiFuel = e.target.checked; saveS(); syncFuelBtn(); drawPois(visibleKeys()); };
  $('#tgP').onchange = e => { S.showPlaces = e.target.checked; saveS(); drawPlaces(); };
  $('#tgU').onchange = e => { S.showUrban = e.target.checked; saveS(); restyle(); redrawBarriers(); };
  $('#tgG').onchange = e => { S.poiPolice = e.target.checked; saveS(); drawPois(visibleKeys()); };
};
function setLegend(on) { document.body.classList.toggle('legoff', !on); S.legend = on; saveS(); }
$('#legClose').onclick = () => setLegend(false);
$('#legOpen').onclick = () => setLegend(true);
document.body.classList.toggle('legoff', S.legend === false);

// ---------- Satellite, logo, écran d'accueil ----------
$('#bSat').onclick = () => {
  if (S.base === 'photo') setBase(S.lastPlan || 'ign');
  else { S.lastPlan = S.base; setBase('photo'); toast('Vue satellite', 1200); }
};
$('#bSat').classList.toggle('on', S.base === 'photo');
function syncFuelBtn() { $('#bFuel').classList.toggle('on', !!S.poiFuel); }
$('#bFuel').onclick = () => { S.poiFuel = !S.poiFuel; saveS(); syncFuelBtn(); drawPois(visibleKeys()); toast(S.poiFuel ? 'Stations-service affichées' : 'Stations-service masquées', 1400); };
syncFuelBtn();
$('#bLogo').onclick = () => openSheet('<h2>ROCCODURO' + X + '</h2><img src="logo.jpg" alt="Logo ROCCODURO" style="width:100%;max-width:340px;display:block;margin:0 auto 10px;border-radius:14px;background:#fff">' +
  '<p>GPS enduro : chemins colorés selon la probabilité d\'autorisation, itinéraires qui privilégient les chemins, guidage, signalements partagés, mode hors ligne.</p>' +
  '<p class="small">Données : © contributeurs OpenStreetMap, © IGN. Les couleurs sont une estimation : le panneau sur place fait foi.</p>');
setTimeout(() => { const sp = $('#splash'); sp.classList.add('out'); setTimeout(() => sp.remove(), 500); }, 1300);

// ---------- Profil (enregistré sur ce téléphone) ----------
const MOTOS = {
  Sherco: ['125 SE Factory', '250 SE Factory', '300 SE Factory', '250 SEF Factory', '300 SEF Factory', '450 SEF Factory', '500 SEF Factory', '300 SE EnduroGP Replica', '300 SEF EnduroGP Replica'],
  Beta: ['RR X-Pro 125 2T', 'RR X-Pro 200 2T', 'RR X-Pro 250 2T', 'RR X-Pro 300 2T', 'RR X-Pro 350 4T', 'RR X-Pro 390 4T', 'RR X-Pro 430 4T', 'RR X-Pro 480 4T', 'RR Race 125 2T', 'RR Race 200 2T', 'RR Race 250 2T', 'RR Race 300 2T', 'RR Race 350 4T', 'RR Race 390 4T', 'RR Race 430 4T', 'RR Race 480 4T'],
  KTM: ['300 EXC', '300 EXC Hardenduro', '300 EXC Six Days', '250 EXC-F', '350 EXC-F', '450 EXC-F', '500 EXC-F', '250 EXC-F Six Days', '350 EXC-F Six Days', '450 EXC-F Six Days', '500 EXC-F Six Days'],
  Husqvarna: ['TE 300', 'FE 250', 'FE 350', 'FE 450', 'FE 501']
};
const CC = ['125', '250', '300', '450', 'Autre'];
function syncAvatar() {
  const p = S.profile, a = $('#avatar');
  if (p && p.pseudo) { a.textContent = p.pseudo.trim().slice(0, 2).toUpperCase(); $('#bProfile').classList.add('has'); }
}
function profilePanel(first) {
  const p = Object.assign({ pseudo: S.pseudo || '', cc: '', marque: '', modele: '' }, S.profile || {});
  const models = m => (MOTOS[m] || []).slice().sort((a, b) => (b.includes(p.cc) && p.cc ? 1 : 0) - (a.includes(p.cc) && p.cc ? 1 : 0));
  const render = () => {
    const list = models(p.marque);
    openSheet('<h2>' + (first ? 'Bienvenue sur ROCCODURO' : 'Mon profil') + X + '</h2>' +
      (first ? '<p class="small">Crée ton profil : il reste sur ce téléphone et ne sera plus demandé.</p>' : '') +
      '<label for="pfP">Pseudo</label><input type="text" id="pfP" maxlength="30" value="' + esc(p.pseudo) + '" placeholder="Ex. Rocco78">' +
      '<label>Cylindrée</label><div class="chips2">' + CC.map(c => '<button data-cc="' + c + '"' + (p.cc === c ? ' class="sel"' : '') + '>' + c + (c !== 'Autre' ? ' cc' : '') + '</button>').join('') + '</div>' +
      '<label for="pfM">Marque</label><select id="pfM"><option value="">Choisir…</option>' + Object.keys(MOTOS).concat(['Autre']).map(m => '<option' + (p.marque === m ? ' selected' : '') + '>' + m + '</option>').join('') + '</select>' +
      (p.marque && p.marque !== 'Autre' ? '<label for="pfMo">Modèle (gamme enduro homologuée 2026)</label><select id="pfMo"><option value="">Choisir…</option>' + list.map(m => '<option' + (p.modele === m ? ' selected' : '') + '>' + esc(m) + '</option>').join('') + '<option value="__autre"' + (p.modele && !list.includes(p.modele) ? ' selected' : '') + '>Autre modèle…</option></select>' : '') +
      (p.marque === 'Autre' || (p.modele && !list.includes(p.modele)) || p._autre ? '<label for="pfMt">Ta moto</label><input type="text" id="pfMt" maxlength="40" value="' + esc(list.includes(p.modele) ? '' : p.modele) + '" placeholder="Marque et modèle">' : '') +
      (first ? '' : '<hr><p><b>Mon groupe d\'amis</b><br><span class="small">Les endroits partagés s\'affichent chez tous les membres du groupe.</span></p>' +
        (S.group ? '<p>Code du groupe : <b>' + esc(S.group) + '</b></p><div class="row"><button class="blue" id="grInv">Inviter des amis</button><button class="ghost" id="grQuit">Quitter le groupe</button></div>'
          : '<div class="row"><button class="blue" id="grNew">Créer un groupe</button></div><label for="grCode">Ou rejoindre avec un code</label><div class="row"><input type="text" id="grCode" placeholder="RCD-XXXXXX" autocapitalize="characters"><button id="grJoin" style="flex:0 0 auto">Rejoindre</button></div>')) +
      '<button class="pri" id="pfOk" style="width:100%;margin-top:14px">' + (first ? 'C\'est parti' : 'Enregistrer') + '</button>' +
      (first ? '<button class="ghost" id="pfSkip" style="width:100%;margin-top:8px">Plus tard</button>' : ''));
    const keep = () => { p.pseudo = $('#pfP').value.trim(); const t = $('#pfMt'); if (t) p.modele = t.value.trim(); };
    document.querySelectorAll('[data-cc]').forEach(b => b.onclick = () => { keep(); p.cc = b.dataset.cc; render(); });
    $('#pfM').onchange = e => { keep(); p.marque = e.target.value; p.modele = ''; p._autre = false; render(); };
    const mo = $('#pfMo'); if (mo) mo.onchange = e => { keep(); if (e.target.value === '__autre') { p._autre = true; p.modele = ''; } else { p._autre = false; p.modele = e.target.value; } render(); };
    const done = () => { closeSheet(); if (first) { if (!Object.keys(depsInstalled()).length) autoFirstDeps(); } else toast('Profil enregistré'); };
    $('#pfOk').onclick = () => {
      keep();
      if (!p.pseudo) { toast('Choisis un pseudo'); return; }
      S.profile = { pseudo: p.pseudo, cc: p.cc, marque: p.marque, modele: p.modele, since: (S.profile && S.profile.since) || new Date().toISOString() };
      S.pseudo = p.pseudo; saveS(); syncAvatar(); done();
    };
    const gn = $('#grNew'); if (gn) gn.onclick = () => { keep(); S.group = newGroupCode(); saveS(); render(); shareInvite(); syncPlaces(); };
    const gj = $('#grJoin'); if (gj) gj.onclick = () => { keep(); if (joinGroup($('#grCode').value)) { toast('Groupe rejoint : ' + S.group); render(); } };
    const gi = $('#grInv'); if (gi) gi.onclick = shareInvite;
    const gq = $('#grQuit'); if (gq) gq.onclick = async () => { keep(); S.group = null; saveS(); places = places.filter(p => p.mine !== false); await idb('places', 'readwrite', st => { st.clear(); for (const p of places) st.put(p); }); drawPlaces(); render(); };
    const sk = $('#pfSkip'); if (sk) sk.onclick = () => { S.profile = { pseudo: '', skipped: true }; saveS(); done(); };
  };
  render();
}
$('#bProfile').onclick = () => profilePanel(false);
syncAvatar();

// ---------- Démarrage ----------
window.addEventListener('online', () => { toast('Connexion retrouvée'); syncReports(); refreshView(); });
window.addEventListener('offline', () => toast('Hors ligne : seules les zones téléchargées sont disponibles', 3500));
// Mises à jour de l'appli : vérifiées à chaque ouverture et au retour dans l'appli, puis rechargement automatique
async function checkAppUpdate(manual) {
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    const v = (await r.json()).v;
    if (v && v !== APP_VERSION) {
      let tried = ''; try { tried = sessionStorage.getItem('rcd-upd') || ''; sessionStorage.setItem('rcd-upd', v); } catch (e) {}
      if (tried === v) { if (manual) toast('Nouvelle version prête : ferme complètement l\'appli puis rouvre-la', 5000); return; } // évite une boucle
      toast('Nouvelle version de l\'appli, rechargement…', 0);
      try { const reg = await navigator.serviceWorker.getRegistration(); if (reg) await reg.update(); } catch (e) {}
      setTimeout(() => location.reload(), 600);
    } else if (manual) toast('L\'appli est à jour (version ' + APP_VERSION + ')');
  } catch (e) { if (manual) toast('Impossible de vérifier sans réseau'); }
}
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
if (navigator.onLine) checkAppUpdate();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine && !NAV.on) checkAppUpdate(); });
loadReports().then(() => syncReports());
loadPlaces().then(() => syncPlaces());
setInterval(() => syncPlaces(), 2 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { syncPlaces(); syncReports(); } });
checkDepUpdates();
if (!S.profile) setTimeout(() => profilePanel(true), 1500); // une seule fois : le profil reste ensuite sur le téléphone
setInterval(() => syncReports(), 5 * 60 * 1000);
refreshView();
}
