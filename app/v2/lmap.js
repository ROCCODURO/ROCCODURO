/* ROCCODURO v2 – petite couche de compatibilité « façon Leaflet » au-dessus de MapLibre GL.
   L'appli garde son code (L.map, L.polyline, L.marker…) mais la carte est dessinée par la puce graphique :
   zoom fluide, rotation, vue inclinée 3D native. Seules les fonctions utilisées par ROCCODURO sont fournies. */
(function () {
  'use strict';
  const ml = window.maplibregl;
  let seq = 0;
  const nid = p => p + (++seq);
  const toLngLat = ll => Array.isArray(ll) ? [ll[1], ll[0]] : [ll.lng != null ? ll.lng : ll.lon, ll.lat];
  const LL = (lat, lng) => ({ lat, lng });

  // ---------- Bornes ----------
  class Bounds {
    constructor(s, w, n, e) { this.s = s; this.w = w; this.n = n; this.e = e; }
    getSouth() { return this.s; } getWest() { return this.w; } getNorth() { return this.n; } getEast() { return this.e; }
    getNorthWest() { return LL(this.n, this.w); } getSouthEast() { return LL(this.s, this.e); }
  }
  function latLngBounds(arr) {
    let s = 90, w = 180, n = -90, e = -180;
    for (const p of arr) { const [lo, la] = toLngLat(p); s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo); }
    return new Bounds(s, w, n, e);
  }
  class Pt {
    constructor(x, y) { this.x = x; this.y = y; }
    divideBy(k) { return new Pt(this.x / k, this.y / k); }
    floor() { return new Pt(Math.floor(this.x), Math.floor(this.y)); }
  }

  // ---------- Événements simples ----------
  class Evented {
    on(t, f) { (this._h = this._h || {})[t] = (this._h[t] || []).concat(f); return this; }
    fire(t, ev) { for (const f of (this._h && this._h[t]) || []) f(ev); }
    has(t) { return !!(this._h && this._h[t] && this._h[t].length); }
  }

  // ---------- Couches tuiles (fonds, surcouches, WMS) ----------
  class TileLayer extends Evented {
    constructor(url, o) { super(); this.url = url; this.o = o || {}; this.id = nid('t'); }
    tiles() {
      const u = this.url;
      if (this.o.wms) return [u];
      if (u.includes('{s}')) return (this.o.subdomains || 'abc').split('').map(s => u.replace('{s}', s));
      return [u];
    }
    addTo(m) { m.addLayer(this); return this; }
    bringToBack() { if (this._m) this._m._order(); return this; }
    _add(m) {
      this._m = m;
      const o = this.o, map = m.ml;
      const src = { type: 'raster', tiles: this.tiles(), tileSize: o.tileSize || 256, minzoom: o.minZoom || 0, maxzoom: o.maxNativeZoom || o.maxZoom || 19, attribution: o.attribution || '' };
      if (!map.getSource(this.id)) map.addSource(this.id, src);
      const paint = { 'raster-opacity': o.opacity != null ? o.opacity : 1, 'raster-fade-duration': 150 };
      if (o.grey) { paint['raster-saturation'] = -1; paint['raster-brightness-min'] = 0.35; paint['raster-contrast'] = -0.2; }
      this.rank = o.pane === 'labels' ? 9000 : o.base ? 0 : (o.wms ? 1000 : 1500) + (o.zIndex || 0);
      m._addLayer({ id: this.id, type: 'raster', source: this.id, paint }, this.rank);
    }
    _remove(m) { const map = m.ml; if (map.getLayer(this.id)) map.removeLayer(this.id); if (map.getSource(this.id)) map.removeSource(this.id); m._forget(this.id); this._m = null; }
  }
  function tileLayer(url, o) { return new TileLayer(url, o); }
  tileLayer.wms = (url, o) => {
    const q = '?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=' + encodeURIComponent(o.layers) + '&STYLES=&FORMAT=' + encodeURIComponent(o.format || 'image/png') +
      '&TRANSPARENT=' + (o.transparent ? 'TRUE' : 'FALSE') + '&CRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}';
    return new TileLayer(url + q, Object.assign({}, o, { wms: true }));
  };
  // L.TileLayer.extend(...) : l'appli s'en sert pour griser les routes ; ici c'est un simple réglage de couleur
  const TileLayerNS = { extend: () => function (url, o) { return new TileLayer(url, Object.assign({}, o, { grey: true })); } };

  // ---------- Objets vectoriels : traits et ronds ----------
  class Vec extends Evented {
    constructor(kind, geom, o) { super(); this.kind = kind; this.geom = geom; this.o = Object.assign({}, o); this.fid = ++seq; this.z = seq; }
    addTo(g) { (g.addLayer ? g : g).addLayer(this); return this; }
    setStyle(st) { Object.assign(this.o, st); this._g && this._g._dirty(); return this; }
    setLatLng(ll) { this.geom = ll; this._g && this._g._dirty(); return this; }
    getLatLng() { return LL(this.geom[0] != null ? this.geom[0] : this.geom.lat, this.geom[1] != null ? this.geom[1] : this.geom.lng); }
    setRadius(r) { this.o.radius = r; this._g && this._g._dirty(); return this; }
    feature() {
      const o = this.o, p = { fid: this.fid, z: this.z, inter: o.interactive === false ? 0 : 1 };
      if (this.kind === 'line') {
        const segs = Array.isArray(this.geom[0]) && Array.isArray(this.geom[0][0]) ? this.geom : [this.geom];
        const wt = o.weight != null ? o.weight : 3; Object.assign(p, { color: o.color || '#3388ff', weight: wt, wk: Math.max(1, Math.round(wt)), opacity: o.opacity != null ? o.opacity : 1, dash: o.dashArray || '' });
        return { type: 'Feature', properties: p, geometry: { type: 'MultiLineString', coordinates: segs.map(s => s.map(toLngLat)) } };
      }
      const c = toLngLat(this.geom);
      Object.assign(p, { color: o.color || '#3388ff', weight: o.weight != null ? o.weight : 2, fill: o.fillColor || o.color || '#3388ff', fop: o.fillOpacity != null ? o.fillOpacity : 0.2 });
      if (this.kind === 'circleM') { p.r0 = 0; p.r22 = 0; p.rad = o.radius || 6; } // rayon en pixels
      else { const mpp0 = 156543.03 * Math.cos(c[1] * Math.PI / 180); p.rad = 0; p.r0 = (o.radius || 10) / mpp0; p.r22 = (o.radius || 10) / mpp0 * Math.pow(2, 22); } // rayon en mètres
      return { type: 'Feature', properties: p, geometry: { type: 'Point', coordinates: c } };
    }
  }

  // ---------- Marqueurs HTML ----------
  class Marker extends Evented {
    constructor(ll, o) { super(); this.ll = ll; this.o = o || {}; this.el = document.createElement('div'); this._icon(this.o.icon); }
    _icon(ic) {
      ic = ic || { html: '', iconSize: [20, 20], iconAnchor: [10, 10] };
      this.ic = ic; this.el.innerHTML = ic.html || '';
      this.el.style.width = (ic.iconSize || [0])[0] + 'px'; this.el.style.height = (ic.iconSize || [0, 0])[1] + 'px';
      this.el.style.zIndex = String(500 + (this.o.zIndexOffset || 0));
      if (this.o.interactive === false) this.el.style.pointerEvents = 'none';
      if (this.mk) this.mk.setOffset([-(ic.iconAnchor || [0, 0])[0], -(ic.iconAnchor || [0, 0])[1]]);
    }
    addTo(g) { g.addLayer(this); return this; }
    setLatLng(ll) { this.ll = ll; if (this.mk) this.mk.setLngLat(toLngLat(ll)); return this; }
    getLatLng() { if (this.mk) { const p = this.mk.getLngLat(); return LL(p.lat, p.lng); } const c = toLngLat(this.ll); return LL(c[1], c[0]); }
    setIcon(ic) { this._icon(ic); return this; }
    _add(map) {
      if (this.mk) return;
      const a = (this.ic && this.ic.iconAnchor) || [0, 0];
      this.mk = new ml.Marker({ element: this.el, anchor: 'top-left', offset: [-a[0], -a[1]], draggable: !!this.o.draggable }).setLngLat(toLngLat(this.ll)).addTo(map);
      this.el.addEventListener('click', ev => { ev.stopPropagation(); this.fire('click', { originalEvent: ev, latlng: this.getLatLng(), target: this }); });
      if (this.o.draggable) this.mk.on('dragend', () => this.fire('dragend', { target: this }));
    }
    _remove() { if (this.mk) { this.mk.remove(); this.mk = null; } }
  }
  const divIcon = o => o;

  // ---------- Groupes ----------
  class Group {
  static n = 0;
    constructor() { this.items = new Set(); this.id = nid('g'); this.m = null; this.on = false; this.rank = 2000 + (++Group.n) * 10; }
    addLayer(x) { this.items.add(x); x._g = this; if (this.on) { if (x instanceof Marker) x._add(this.m.ml); else this._dirty(); } return this; }
    removeLayer(x) { if (!this.items.delete(x)) return this; if (x instanceof Marker) x._remove(); else this._dirty(); x._g = null; return this; }
    clearLayers() { for (const x of this.items) { if (x instanceof Marker) x._remove(); x._g = null; } this.items.clear(); this._dirty(); return this; }
    addTo(m) { m.addLayer(this); return this; }
    _show(m) {
      this.m = m; this.on = true;
      for (const x of this.items) if (x instanceof Marker) x._add(m.ml);
      this._dirty(true);
    }
    _hide() { this.on = false; for (const x of this.items) if (x instanceof Marker) x._remove(); const map = this.m && this.m.ml; if (map) for (const id of this.layers || []) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none'); }
    _dirty(now) {
      if (!this.on || !this.m) return;
      if (now) return this._flush();
      if (this._t) return;
      this._t = requestAnimationFrame(() => { this._t = null; this._flush(); });
    }
    _flush() {
      const m = this.m, map = m.ml; if (!this.on || !map.isStyleLoaded()) { if (map) map.once('idle', () => this._dirty()); return; }
      const feats = [];
      for (const x of this.items) if (!(x instanceof Marker)) feats.push(x.feature());
      const fc = { type: 'FeatureCollection', features: feats };
      if (!map.getSource(this.id)) map.addSource(this.id, { type: 'geojson', data: fc, tolerance: 0.3, buffer: 64 });
      else map.getSource(this.id).setData(fc);
      this.layers = this.layers || [];
      // une couche par style de pointillés (non réglable trait par trait dans MapLibre)
      const keys = new Map();
      for (const f of feats) if (f.geometry.type === 'MultiLineString') { const d = f.properties.dash, w = f.properties.wk; keys.set(d + '|' + w, [d, w]); }
      for (const [k, [d, w]] of keys) {
        const id = this.id + '-l-' + k.replace(/[^0-9a-z]/gi, '_');
        if (map.getLayer(id)) { map.setLayoutProperty(id, 'visibility', 'visible'); continue; }
        const lay = { id, type: 'line', source: this.id, filter: ['all', ['has', 'dash'], ['==', ['get', 'dash'], d], ['==', ['get', 'wk'], w]],
          layout: { 'line-cap': d ? 'butt' : 'round', 'line-join': 'round', 'line-sort-key': ['get', 'z'] },
          paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'weight'], 'line-opacity': ['get', 'opacity'] } };
        if (d) lay.paint['line-dasharray'] = d.split(/[ ,]+/).map(Number).map(v => Math.max(0.1, v / w));
        m._addLayer(lay, this.rank); this.layers.push(id);
      }
      const cid = this.id + '-c';
      if (feats.some(f => f.geometry.type === 'Point') && !map.getLayer(cid)) {
        m._addLayer({ id: cid, type: 'circle', source: this.id, filter: ['has', 'fop'],
          paint: { 'circle-color': ['get', 'fill'], 'circle-opacity': ['get', 'fop'], 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': ['get', 'weight'],
            'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 0, ['+', ['get', 'rad'], ['get', 'r0']], 22, ['+', ['get', 'rad'], ['get', 'r22']]], 'circle-pitch-alignment': 'map' } }, this.rank + 5);
        this.layers.push(cid);
      } else if (map.getLayer(cid)) map.setLayoutProperty(cid, 'visibility', 'visible');
    }
    _hit(f) { for (const x of this.items) if (x.fid === f.properties.fid) return x; return null; }
  }

  // ---------- La carte ----------
  class LMap extends Evented {
    constructor(id, o) {
      super();
      o = o || {};
      const c = o.center || [46.6, 2.4];
      this.ml = new ml.Map({ container: id, style: { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#d9d6cf' } }] },
        center: [c[1], c[0]], zoom: o.zoom || 13, maxZoom: o.maxZoom || 19, attributionControl: false, dragRotate: false, pitchWithRotate: false, fadeDuration: 150, maxPitch: 70 });
      this.ml.touchZoomRotate.disableRotation();
      this._ranks = new Map(); this._defaultGroup = new Group(); this._defaultGroup.rank = 8000;
      this.attribution = new ml.AttributionControl({ compact: true, customAttribution: '' });
      this.ml.addControl(this.attribution, 'bottom-right');
      this.attributionControl = { setPrefix: t => { this.attribution.options.customAttribution = t; } };
      this.dragging = { enable: () => this.ml.dragPan.enable(), disable: () => this.ml.dragPan.disable() };
      this.touchZoom = { enable: () => this.ml.touchZoomRotate.enable(), disable: () => this.ml.touchZoomRotate.disable() };
      this.doubleClickZoom = { enable: () => this.ml.doubleClickZoom.enable(), disable: () => this.ml.doubleClickZoom.disable() };
      this._pending = [];
      this.ml.on('load', () => { this._ready = true; const p = this._pending; this._pending = []; p.forEach(f => f()); });
      this._events();
    }
    _when(f) { if (this._ready) f(); else this._pending.push(f); }
    _addLayer(spec, rank) {
      const map = this.ml; this._ranks.set(spec.id, rank);
      let before, best = Infinity;
      for (const l of map.getStyle().layers) { const r = this._ranks.get(l.id); if (r != null && r > rank && r < best) { best = r; before = l.id; } }
      map.addLayer(spec, before);
    }
    _forget(id) { this._ranks.delete(id); }
    _order() { /* l'ordre est géré au moment de l'ajout */ }
    addLayer(x) {
      if (x instanceof Group) { this._when(() => x._show(this)); return this; }
      if (x instanceof TileLayer) { this._when(() => x._add(this)); (this._tiles = this._tiles || new Set()).add(x); return this; }
      if (x instanceof Marker) { this._defaultGroup.items.add(x); x._g = this._defaultGroup; this._when(() => x._add(this.ml)); return this; }
      if (x instanceof Vec) { if (!this._defaultGroup.on) this._when(() => this._defaultGroup._show(this)); this._defaultGroup.addLayer(x); return this; }
      return this;
    }
    removeLayer(x) {
      if (!x) return this;
      if (x instanceof Group) { x._hide(); return this; }
      if (x instanceof TileLayer) { if (x._m) x._remove(this); else this._when(() => x._m && x._remove(this)); this._tiles && this._tiles.delete(x); return this; }
      if (x instanceof Marker || x instanceof Vec) { (x._g || this._defaultGroup).removeLayer(x); }
      return this;
    }
    hasLayer(x) { if (x instanceof Group) return x.on; if (x instanceof TileLayer) return !!(this._tiles && this._tiles.has(x)); return !!x._g; }
    createPane() { return { style: {} }; }
    getPane() { return { style: {} }; }
    getContainer() { return this.ml.getContainer(); }
    getZoom() { return Math.round(this.ml.getZoom() * 100) / 100; }
    setZoom(z, o) { (o && o.animate === false) ? this.ml.jumpTo({ zoom: z }) : this.ml.easeTo({ zoom: z, duration: 250 }); return this; }
    getCenter() { const c = this.ml.getCenter(); return LL(c.lat, c.lng); }
    getBounds() { // vue inclinée : on ignore l'horizon lointain (sinon on chargerait des chemins à des dizaines de km)
      const map = this.ml;
      if (map.getPitch() < 20) { const b = map.getBounds(); return new Bounds(b.getSouth(), b.getWest(), b.getNorth(), b.getEast()); }
      const c = map.getCanvas(), w = c.clientWidth, h = c.clientHeight, top = h * 0.3;
      return latLngBounds([[0, top], [w, top], [0, h], [w, h]].map(p => { const q = map.unproject(p); return [q.lat, q.lng]; }));
    }
    setView(ll, z, o) {
      const opt = { center: toLngLat(ll), zoom: z != null ? z : this.ml.getZoom() };
      if (o && o.animate === false) this.ml.jumpTo(opt); else this.ml.easeTo(Object.assign(opt, { duration: 400 }));
      return this;
    }
    fitBounds(b, o) {
      o = o || {}; const tl = o.paddingTopLeft || [20, 20], br = o.paddingBottomRight || [20, 20];
      this.ml.fitBounds([[b.w, b.s], [b.e, b.n]], { padding: { top: tl[1], left: tl[0], bottom: br[1], right: br[0] }, duration: 500, maxZoom: 17 });
      return this;
    }
    panBy(d, o) { this.ml.panBy(d, { duration: o && o.animate === false ? 0 : 300 }); return this; }
    invalidateSize() { this.ml.resize(); return this; }
    project(ll, z) { // pixel « monde » à un zoom (calcul de tuiles)
      const lat = ll.lat, lng = ll.lng != null ? ll.lng : ll.lon, s = 256 * Math.pow(2, z), sin = Math.sin(lat * Math.PI / 180);
      return new Pt((lng + 180) / 360 * s, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s);
    }
    _events() {
      const map = this.ml, ev = e => ({ latlng: LL(e.lngLat.lat, e.lngLat.lng), originalEvent: e.originalEvent, point: e.point });
      const groups = () => {
        const out = []; for (const l of map.getStyle().layers) if (/^g\d+-/.test(l.id)) out.push(l.id); return out;
      };
      let lastCtx = 0;
      const ctx = ev2 => { if (Date.now() - lastCtx < 800) return; lastCtx = Date.now(); this.fire('contextmenu', ev2); };
      map.on('click', e => {
        if (Date.now() - lastCtx < 700) return;
        const tg = e.originalEvent && e.originalEvent.target; if (tg && tg.closest && tg.closest('.maplibregl-marker')) return;
        // traits et ronds cliquables d'abord (tolérance de 10 px pour le doigt)
        const ids = groups().filter(id => map.getLayoutProperty(id, 'visibility') !== 'none');
        if (ids.length) {
          const p = e.point, hits = map.queryRenderedFeatures([[p.x - 10, p.y - 10], [p.x + 10, p.y + 10]], { layers: ids }).filter(f => f.properties.inter);
          hits.sort((a, b) => b.properties.z - a.properties.z);
          for (const f of hits) {
            const gid = f.layer.id.split('-')[0];
            const g = Group.all.get(gid); const x = g && g._hit(f);
            if (x && x.has('click')) { const ee = ev(e); ee.target = x; x.fire('click', ee); return; }
          }
        }
        this.fire('click', ev(e));
      });
      map.on('contextmenu', e => ctx(ev(e)));
      // pendant le guidage la carte bouge en continu : on prévient l'appli au plus une fois par seconde
      let mvLast = 0, mvT = null;
      const mvFire = () => { mvLast = Date.now(); mvT = null; this.fire('moveend', {}); };
      map.on('moveend', () => { if (mvT) return; const w = 1000 - (Date.now() - mvLast); if (w <= 0) mvFire(); else mvT = setTimeout(mvFire, w); });
      map.on('dragstart', () => this.fire('dragstart', {}));
      // appui long au doigt = menu (comme le clic droit)
      let t = null, start = null;
      const cont = map.getCanvasContainer();
      cont.addEventListener('touchstart', e => {
        if (e.touches.length !== 1) { clearTimeout(t); return; }
        const r = cont.getBoundingClientRect(), x = e.touches[0].clientX - r.left, y = e.touches[0].clientY - r.top; start = [x, y];
        clearTimeout(t); t = setTimeout(() => { const ll = map.unproject(start); ctx({ latlng: LL(ll.lat, ll.lng), originalEvent: e }); }, 550);
      }, { passive: true });
      cont.addEventListener('touchmove', e => { if (!start) return; const r = cont.getBoundingClientRect(); if (Math.hypot(e.touches[0].clientX - r.left - start[0], e.touches[0].clientY - r.top - start[1]) > 10) clearTimeout(t); }, { passive: true });
      cont.addEventListener('touchend', () => clearTimeout(t));
      cont.addEventListener('touchcancel', () => clearTimeout(t));
    }
  }
  Group.all = new Map();
  const _gc = Group.prototype._show;
  Group.prototype._show = function (m) { Group.all.set(this.id, this); return _gc.call(this, m); };

  window.L = {
    isMapLibre: true,
    map: (id, o) => new LMap(id, o),
    tileLayer, TileLayer: TileLayerNS,
    layerGroup: () => new Group(),
    polyline: (ll, o) => new Vec('line', ll, o),
    circleMarker: (ll, o) => new Vec('circleM', ll, o),
    circle: (ll, o) => new Vec('circle', ll, o),
    marker: (ll, o) => new Marker(ll, o),
    divIcon, latLngBounds, latLng: (a, b) => Array.isArray(a) ? LL(a[0], a[1]) : LL(a, b),
    canvas: o => ({ options: Object.assign({ padding: 0.1 }, o) }),
    control: { scale: o => ({ addTo: m => { m.ml.addControl(new ml.ScaleControl({ unit: 'metric' }), 'bottom-left'); } }) },
    DomEvent: { stop: e => { if (e && e.originalEvent && e.originalEvent.stopPropagation) e.originalEvent.stopPropagation(); } }
  };
})();
