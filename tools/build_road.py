#!/usr/bin/env python3
"""
Convert an Overpass Turbo GeoJSON export of OSM roads into data/roads.json,
the compact road network used for offline map drawing and offline routing.

Usage:
    python3 tools/build_roads.py export.geojson data/roads.json

Input : GeoJSON FeatureCollection of LineStrings with a "highway" property
        (Overpass Turbo -> Export -> GeoJSON), or raw Overpass API JSON from a query ending in "out geom;".
Output: compact JSON (integers at 1e-6 degree precision).
Data (c) OpenStreetMap contributors, ODbL.
"""
import json, math, sys, time
from collections import defaultdict

Q = 1_000_000                      # degrees -> integer units
SIMPLIFY_M = 1.5                   # drawing/route geometry tolerance in metres
CLS = {'motorway':0,'motorway_link':0,'trunk':0,'trunk_link':0,
       'primary':1,'primary_link':1,'secondary':2,'secondary_link':2,
       'tertiary':3,'tertiary_link':3,'unclassified':4,'road':4,
       'residential':5,'living_street':6}

def mxy(lat, lng, lat0):
    return ((lng) * math.cos(math.radians(lat0)) * 111320.0, lat * 110574.0)

def hav(a, b):
    R = 6371000.0
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dl = math.radians(b[1] - a[1]); dp = p2 - p1
    h = math.sin(dp/2)**2 + math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2
    return 2*R*math.asin(math.sqrt(h))

def rdp(pts, tol):
    if len(pts) < 3: return pts
    lat0 = pts[0][0]
    xy = [mxy(p[0], p[1], lat0) for p in pts]
    keep = [False]*len(pts); keep[0] = keep[-1] = True
    stack = [(0, len(pts)-1)]
    while stack:
        i, j = stack.pop()
        ax, ay = xy[i]; bx, by = xy[j]
        dx, dy = bx-ax, by-ay; L2 = dx*dx+dy*dy
        md, mk = -1, -1
        for k in range(i+1, j):
            px, py = xy[k]
            if L2 == 0: d = math.hypot(px-ax, py-ay)
            else:
                t = max(0, min(1, ((px-ax)*dx+(py-ay)*dy)/L2))
                d = math.hypot(px-(ax+t*dx), py-(ay+t*dy))
            if d > md: md, mk = d, k
        if md > tol:
            keep[mk] = True; stack.append((i, mk)); stack.append((mk, j))
    return [p for p, k in zip(pts, keep) if k]

def main(src, dst):
    gj = json.load(open(src, encoding='utf-8'))
    if 'elements' in gj:          # raw Overpass API JSON ("out geom") -> same shape as GeoJSON
        gj = {'features': [
            {'geometry': {'type': 'LineString', 'coordinates': [[p['lon'], p['lat']] for p in e['geometry']]},
             'properties': e.get('tags', {})}
            for e in gj['elements'] if e.get('type') == 'way' and e.get('geometry')]}
    ways = []
    for f in gj['features']:
        g = f.get('geometry') or {}
        p = f.get('properties') or {}
        if g.get('type') != 'LineString': continue
        hw = p.get('highway')
        if hw not in CLS: continue
        pts = [(round(c[1]*Q), round(c[0]*Q)) for c in g['coordinates']]
        ded = [pts[0]]
        for q in pts[1:]:
            if q != ded[-1]: ded.append(q)
        if len(ded) < 2: continue
        ow = str(p.get('oneway', '')).lower()
        junction = str(p.get('junction', '')).lower()
        if ow in ('-1', 'reverse'):
            ded.reverse(); o = 1
        elif ow in ('yes', 'true', '1') or junction in ('roundabout', 'circular'):
            o = 1
        else:
            o = 0
        ways.append((ded, CLS[hw], o))

    use = defaultdict(int)
    for pts, _, _ in ways:
        for q in pts: use[q] += 1
    def is_junction(q, idx, n): return idx == 0 or idx == n-1 or use[q] >= 2

    node_id = {}; nodes = []
    def nid(q):
        if q not in node_id:
            node_id[q] = len(nodes); nodes.append(q)
        return node_id[q]

    edges = []   # [u, v, len_m, cls, ow, geom(list of q)]
    for pts, cls, o in ways:
        start = 0
        for i in range(1, len(pts)):
            if is_junction(pts[i], i, len(pts)):
                seg = pts[start:i+1]
                L = sum(hav((a[0]/Q, a[1]/Q), (b[0]/Q, b[1]/Q)) for a, b in zip(seg, seg[1:]))
                simp = rdp([(a[0]/Q, a[1]/Q) for a in seg], SIMPLIFY_M)
                simp = [(round(a*Q), round(b*Q)) for a, b in simp]
                edges.append([nid(seg[0]), nid(seg[-1]), L, cls, o, simp])
                start = i

    # largest connected component (undirected)
    parent = list(range(len(nodes)))
    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]; x = parent[x]
        return x
    for u, v, *_ in edges:
        ru, rv = find(u), find(v)
        if ru != rv: parent[ru] = rv
    sizes = defaultdict(int)
    for u, v, *_ in edges: sizes[find(u)] += 1
    main_root = max(sizes, key=sizes.get)

    out_nodes = []
    for la, lo in nodes: out_nodes += [la, lo]
    out_edges = []
    for u, v, L, cls, o, geom in edges:
        inner = geom[1:-1]; g = []; pla, plo = nodes[u]
        for la, lo in inner:
            g += [la-pla, lo-plo]; pla, plo = la, lo
        out_edges.append([u, v, round(L, 1), cls, o, 1 if find(u) == main_root else 0, g])

    lats = [n[0] for n in nodes]; lngs = [n[1] for n in nodes]
    out = {'v': 1, 'q': Q, 'built': time.strftime('%Y-%m-%d'),
           'attribution': 'Road data (c) OpenStreetMap contributors, ODbL',
           'bbox': [min(lats)/Q, min(lngs)/Q, max(lats)/Q, max(lngs)/Q],
           'nodes': out_nodes, 'edges': out_edges}
    with open(dst, 'w') as fh: json.dump(out, fh, separators=(',', ':'))
    print('ways', len(ways), 'nodes', len(nodes), 'edges', len(edges),
          'main-component edges', sizes[main_root], 'of', len(edges))
    print('bbox', out['bbox'])

if __name__ == '__main__':
    if len(sys.argv) != 3: sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
