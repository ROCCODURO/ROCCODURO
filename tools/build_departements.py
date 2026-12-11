#!/usr/bin/env python3
"""ROCCODURO – prépare un fichier de chemins par département à partir des extraits OpenStreetMap (Geofabrik).

Usage : python tools/build_departements.py --deps 78,28,91 --out site/data [--cache .cache]
Le fichier produit (data/dep-78.json) contient les chemins, routes et barrières de toutes
les cases (0,08° × 0,12°) qui touchent le département, au format attendu par l'appli.
"""
import argparse, json, math, os, re, sys, time, urllib.request, gzip
from datetime import date

import osmium
from shapely.geometry import shape, box, Polygon, Point
from shapely.strtree import STRtree

DLAT, DLON = 0.08, 0.12  # doit correspondre à app.js
GEOFABRIK = 'https://download.geofabrik.de/europe/france/{}-latest.osm.pbf'
DEPS_GEOJSON = 'https://raw.githubusercontent.com/gregoiredavid/france-geojson/master/departements-version-simplifiee.geojson'
HW = {'track', 'path', 'bridleway', 'unclassified', 'residential', 'living_street', 'service', 'road',
      'tertiary', 'tertiary_link', 'secondary', 'secondary_link', 'primary', 'primary_link'}
URBAN = {'residential', 'commercial', 'industrial', 'retail'}
SKIP_SERVICE = {'driveway', 'parking_aisle', 'drive-through', 'emergency_access'}
KEEP = re.compile(r'^(highway|tracktype|surface|smoothness|access|motor_vehicle|motorcycle|vehicle|motorcar|oneway|name|ref|service|barrier|locked|.*:conditional)$')
REGIONS = {
    'alsace': '67 68', 'aquitaine': '24 33 40 47 64', 'auvergne': '03 15 43 63', 'basse-normandie': '14 50 61',
    'bourgogne': '21 58 71 89', 'bretagne': '22 29 35 56', 'centre': '18 28 36 37 41 45',
    'champagne-ardenne': '08 10 51 52', 'corse': '2A 2B', 'franche-comte': '25 39 70 90', 'haute-normandie': '27 76',
    'ile-de-france': '75 77 78 91 92 93 94 95', 'languedoc-roussillon': '11 30 34 48 66', 'limousin': '19 23 87',
    'lorraine': '54 55 57 88', 'midi-pyrenees': '09 12 31 32 46 65 81 82', 'nord-pas-de-calais': '59 62',
    'pays-de-la-loire': '44 49 53 72 85', 'picardie': '02 60 80', 'poitou-charentes': '16 17 79 86',
    'provence-alpes-cote-d-azur': '04 05 06 13 83 84', 'rhone-alpes': '01 07 26 38 42 69 73 74',
}
DEP_REGION = {d: r for r, ds in REGIONS.items() for d in ds.split()}


def cell_key(lat, lon):
    return f'{math.floor(lat / DLAT)}_{math.floor(lon / DLON)}'


def cell_box(k):
    i, j = map(int, k.split('_'))
    return box(j * DLON, i * DLAT, (j + 1) * DLON, (i + 1) * DLAT)


def download(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 0 and time.time() - os.path.getmtime(dest) < 20 * 3600:
        return dest
    print('Téléchargement', url, flush=True)
    tmp = dest + '.part'
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=120) as r, open(tmp, 'wb') as f:
                while True:
                    b = r.read(1 << 20)
                    if not b:
                        break
                    f.write(b)
            os.replace(tmp, dest)
            return dest
        except Exception as e:  # réseau capricieux : on réessaie
            print('  échec', e, '– nouvel essai', flush=True)
            time.sleep(10 * (attempt + 1))
    raise SystemExit('Téléchargement impossible : ' + url)


class Collector(osmium.SimpleHandler):
    def __init__(self, bounds, ways, barriers, pois, urban):
        super().__init__()
        self.s, self.w, self.n, self.e = bounds
        self.ways, self.barriers, self.pois, self.urban = ways, barriers, pois, urban

    def poi(self, key, tags, lat, lon):
        am = tags.get('amenity')
        if am not in ('fuel', 'police') or key in self.pois or not self.inside(lat, lon):
            return
        name = tags.get('name') or tags.get('brand') or tags.get('operator') or ''
        if am == 'fuel':
            kind = 'f'
        else:
            txt = (tags.get('police', '') + ' ' + name + ' ' + tags.get('operator', '')).lower()
            kind = 'g' if 'gendarmerie' in txt else 'p'
        self.pois[key] = (round(lat, 6), round(lon, 6), kind, name[:60])

    def inside(self, lat, lon):
        return self.s <= lat <= self.n and self.w <= lon <= self.e

    def node(self, n):
        if 'amenity' in n.tags and n.location.valid():
            self.poi(('n', n.id), n.tags, n.location.lat, n.location.lon)
        if 'barrier' in n.tags and n.location.valid() and self.inside(n.location.lat, n.location.lon) and n.id not in self.barriers:
            self.barriers[n.id] = (round(n.location.lat, 6), round(n.location.lon, 6),
                                   {t.k: t.v for t in n.tags if KEEP.match(t.k)})

    def way(self, w):
        if 'amenity' in w.tags and len(w.nodes) and w.nodes[0].location.valid():
            la = sum(nr.location.lat for nr in w.nodes if nr.location.valid()) / len(w.nodes)
            lo = sum(nr.location.lon for nr in w.nodes if nr.location.valid()) / len(w.nodes)
            self.poi(('w', w.id), w.tags, la, lo)
        if w.tags.get('landuse') in URBAN and w.is_closed() and len(w.nodes) >= 4 and w.id not in self.urban:
            pts = [(nr.location.lon, nr.location.lat) for nr in w.nodes if nr.location.valid()]
            if len(pts) >= 4 and any(self.inside(la, lo) for lo, la in pts):
                self.urban[w.id] = pts
        hw = w.tags.get('highway')
        if hw not in HW or w.id in self.ways:
            return
        if hw == 'service' and w.tags.get('service') in SKIP_SERVICE:
            return
        refs, coords, hit = [], [], False
        for nr in w.nodes:
            if not nr.location.valid():
                return
            la, lo = nr.location.lat, nr.location.lon
            refs.append(nr.ref)
            coords.append((round(la, 6), round(lo, 6)))
            hit = hit or self.inside(la, lo)
        if hit and len(coords) >= 2:
            self.ways[w.id] = ({t.k: t.v for t in w.tags if KEEP.match(t.k)}, refs, coords)


def encode_coords(coords):
    out, pl, po = [], 0, 0
    for la, lo in coords:
        a, b = round(la * 1e6), round(lo * 1e6)
        out += [a - pl, b - po]
        pl, po = a, b
    return out


ONF_WFS = ('https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature'
           '&TYPENAMES=ONF.FORETS_PUBLIQUES:ONF_FORETS_PUBLIQUES&OUTPUTFORMAT=application/json&SRSNAME=EPSG:4326'
           '&SORTBY=iidtn_frt&COUNT=500&STARTINDEX={start}&BBOX={s},{w},{n},{e},urn:ogc:def:crs:EPSG::4326')


def tag_forests(ways, bounds, cache):
    """Marque les voies situées en forêt publique : tags['_f'] = 'D' (domaniale) ou 'P' (autre forêt publique),
    tags['_fn'] = nom de la forêt. Source : ONF, via la Géoplateforme IGN. En cas de panne, on continue sans."""
    s, w, n, e = bounds
    path = os.path.join(cache, f'forets-{s:.2f}-{w:.2f}-{n:.2f}-{e:.2f}-{date.today().isocalendar()[1]}.json')
    try:
        if os.path.exists(path):
            feats = json.load(open(path, encoding='utf-8'))
        else:
            feats, start = [], 0
            while True:
                url = ONF_WFS.format(start=start, s=s, w=w, n=n, e=e)
                for attempt in range(4):
                    try:
                        with urllib.request.urlopen(url, timeout=180) as r:
                            page = json.load(r)
                        break
                    except Exception as ex:
                        if attempt == 3:
                            raise
                        print('  forêts : nouvel essai', ex, flush=True); time.sleep(10 * (attempt + 1))
                got = page.get('features') or []
                feats += got
                if len(got) < 500:
                    break
                start += 500
            json.dump(feats, open(path, 'w', encoding='utf-8'))
        print(f'Forêts publiques : {len(feats)} (ONF)', flush=True)
        geoms, info = [], []
        for f in feats:
            try:
                g = shape(f['geometry'])
                if not g.is_valid:
                    g = g.buffer(0)
                if g.is_empty:
                    continue
                pr = f.get('properties') or {}
                geoms.append(g)
                info.append(('D' if pr.get('cdom_frt') == 'OUI' else 'P', pr.get('llib_frt') or 'Forêt publique'))
            except Exception:
                pass
        if not geoms:
            return 0
        tree = STRtree(geoms)
        cnt = 0
        for wid, (tags, refs, coords) in ways.items():
            # au moins la moitié des points de la voie dans la forêt (évite les chemins de lisière)
            pts = coords if len(coords) <= 12 else coords[::max(1, len(coords) // 12)]
            hits = {}
            for la, lo in pts:
                for i in tree.query(Point(lo, la), predicate='intersects'):
                    hits[int(i)] = hits.get(int(i), 0) + 1
            if not hits:
                continue
            i, c = max(hits.items(), key=lambda kv: kv[1])
            if c * 2 >= len(pts):
                tags['_f'], tags['_fn'] = info[i]
                cnt += 1
        return cnt
    except Exception as ex:
        print('Forêts publiques indisponibles :', ex, flush=True)
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--deps', required=True, help='codes séparés par des virgules, ex. 78,28,91')
    ap.add_argument('--out', default='site/data')
    ap.add_argument('--cache', default='.cache')
    ap.add_argument('--pbf', action='append', default=[], help='fichier .osm.pbf local (tests) au lieu de Geofabrik')
    ap.add_argument('--deps-geojson', default=None)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    os.makedirs(a.cache, exist_ok=True)
    codes = [c.strip().upper().zfill(2) for c in a.deps.split(',') if c.strip()]

    gj_path = a.deps_geojson or download(DEPS_GEOJSON, os.path.join(a.cache, 'departements.geojson'))
    feats = {f['properties']['code']: f for f in json.load(open(gj_path, encoding='utf-8'))['features']}
    unknown = [c for c in codes if c not in feats]
    if unknown:
        raise SystemExit('Départements inconnus : ' + ', '.join(unknown))
    polys = {c: shape(f['geometry']) for c, f in feats.items()}

    # cases de chaque département
    dep_cells = {}
    for c in codes:
        mnx, mny, mxx, mxy = polys[c].bounds
        ks = []
        for i in range(math.floor(mny / DLAT), math.floor(mxy / DLAT) + 1):
            for j in range(math.floor(mnx / DLON), math.floor(mxx / DLON) + 1):
                k = f'{i}_{j}'
                if cell_box(k).intersects(polys[c]):
                    ks.append(k)
        dep_cells[c] = ks
    all_cells = {k for ks in dep_cells.values() for k in ks}
    boxes = [cell_box(k).bounds for k in all_cells]
    bounds = (min(b[1] for b in boxes), min(b[0] for b in boxes), max(b[3] for b in boxes), max(b[2] for b in boxes))

    # régions à télécharger : celles des départements choisis et de leurs voisins (les cases débordent)
    union_cells = box(bounds[1], bounds[0], bounds[3], bounds[2])
    regions = sorted({DEP_REGION[d] for d, p in polys.items() if p.intersects(union_cells) and d in DEP_REGION})
    pbfs = a.pbf or [download(GEOFABRIK.format(r), os.path.join(a.cache, r + '.osm.pbf')) for r in regions]
    print('Régions :', ', '.join(regions) if not a.pbf else 'fichiers locaux', flush=True)

    ways, barriers, pois, urban = {}, {}, {}, {}
    for p in pbfs:
        t0 = time.time()
        Collector(bounds, ways, barriers, pois, urban).apply_file(p, locations=True, idx='flex_mem')
        print(f'  {os.path.basename(p)} : {len(ways)} voies, {len(barriers)} barrières ({time.time() - t0:.0f} s)', flush=True)

    # voies en ville (zone d'habitation, commerciale ou industrielle) : masquées par défaut dans l'appli
    polys = []
    for pts in urban.values():
        try:
            g = Polygon(pts)
            if not g.is_valid:
                g = g.buffer(0)
            if not g.is_empty:
                polys.append(g)
        except Exception:
            pass
    if polys:
        tree = STRtree(polys)
        n_u = 0
        for wid, (tags, refs, coords) in ways.items():
            la, lo = coords[len(coords) // 2]
            if len(tree.query(Point(lo, la), predicate='intersects')):
                tags['_u'] = 1; n_u += 1
        for nid, (la, lo, tags) in barriers.items():  # barrières dans les villes : masquées aussi
            if len(tree.query(Point(lo, la), predicate='intersects')):
                tags['_u'] = 1
        print(f'Voies en ville : {n_u} sur {len(ways)} ({len(polys)} zones urbaines)', flush=True)

    # forêts publiques (ONF) : domaniales (État) et autres (communales, départementales…)
    n_f = tag_forests(ways, bounds, a.cache)
    if n_f is not None:
        print(f'Voies en forêt publique : {n_f}', flush=True)

    # index des voies par case
    by_cell = {}
    for wid, (tags, refs, coords) in ways.items():
        for k in {cell_key(la, lo) for la, lo in coords}:
            if k in all_cells:
                by_cell.setdefault(k, []).append(wid)
    poi_cell = {}
    for (la, lo, kind, name) in pois.values():
        k = cell_key(la, lo)
        if k in all_cells:
            poi_cell.setdefault(k, []).append([la, lo, kind, name])
    print(f'Points d\'intérêt : {sum(len(v) for v in poi_cell.values())}', flush=True)
    bar_cell = {}
    for nid, (la, lo, tags) in barriers.items():
        k = cell_key(la, lo)
        if k in all_cells:
            bar_cell.setdefault(k, []).append(nid)

    today = os.environ.get('DATA_DATE') or date.today().isoformat()
    # une petite fichier par case : facile à télécharger et à stocker sur iPhone
    cdir = os.path.join(a.out, 'c')
    os.makedirs(cdir, exist_ok=True)
    sizes = {}
    for k in sorted(all_cells):
        data = {'v': 2, 'k': k, 'date': today,
                'w': [[w, ways[w][0], ways[w][1], encode_coords(ways[w][2])] for w in by_cell.get(k, [])],
                'b': [[n, *barriers[n][:2], barriers[n][2]] for n in bar_cell.get(k, [])],
                'p': poi_cell.get(k, [])}
        raw = json.dumps(data, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
        open(os.path.join(cdir, k + '.json'), 'wb').write(raw)
        sizes[k] = (len(raw), len(gzip.compress(raw, 6)), len(data['w']))
    index = []
    for c in codes:
        ks = dep_cells[c]
        raw = sum(sizes[k][0] for k in ks); gz = sum(sizes[k][1] for k in ks); nw = sum(sizes[k][2] for k in ks)
        print(f'{c} {feats[c]["properties"]["nom"]} : {len(ks)} cases, {nw} voies, {raw / 1e6:.1f} Mo ({gz / 1e6:.1f} Mo compressé)', flush=True)
        index.append({'code': c, 'nom': feats[c]['properties']['nom'], 'date': today, 'bytes': raw, 'gz': gz, 'ways': nw, 'cells': ks})
    json.dump({'v': 2, 'date': today, 'dlat': DLAT, 'dlon': DLON, 'deps': index},
              open(os.path.join(a.out, 'index.json'), 'w', encoding='utf-8'), ensure_ascii=False)


if __name__ == '__main__':
    main()
