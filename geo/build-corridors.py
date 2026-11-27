#!/usr/bin/env python3
"""Find plausible geographic alignments for consecutive station pairs in an OSM rail graph."""

import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import json
import math
from pathlib import Path
import re

import numpy as np
import osmium
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree
from shapely.geometry import LineString


EXTRACTS = 'https://download.openstreetmap.fr/extracts/asia/china/'
FAST_RAIL = re.compile('高速|高铁|客运专线|客专|城际铁路')


def extract(inputs):
    path, cache_dir = inputs
    cache_file = cache_dir / (path.name + '.rail.json')
    if cache_file.exists() and cache_file.stat().st_mtime >= path.stat().st_mtime:
        return cache_file
    ways = {}
    processor = osmium.FileProcessor(str(path)).with_locations().with_filter(osmium.filter.TagFilter(('railway', 'rail')))
    for way in processor:
        if not way.is_way() or way.tags.get('service') or way.tags.get('usage') in {'industrial', 'military', 'tourism', 'test'}:
            continue
        name = way.tags.get('name:zh-Hans') or way.tags.get('name:zh') or way.tags.get('name', '')
        speed = re.match(r'\d+', way.tags.get('maxspeed', ''))
        fast = way.tags.get('highspeed') == 'yes' or bool(FAST_RAIL.search(name)) or bool(speed and int(speed[0]) >= 180)
        nodes = [[node.ref, round(node.lon, 7), round(node.lat, 7)] for node in way.nodes if node.location.valid()]
        if len(nodes) >= 2:
            ways[way.id] = [name, fast, nodes]
    temporary = cache_file.with_suffix('.tmp')
    temporary.write_text(json.dumps(ways, ensure_ascii=False, separators=(',', ':')))
    temporary.replace(cache_file)
    print(f'{path.name}: {len(ways):,} mapped rail ways', flush=True)
    return cache_file


def point_distance(left, right):
    lon_a, lat_a = left
    lon_b, lat_b = right
    return 111.195 * math.hypot((lon_a-lon_b)*math.cos(math.radians((lat_a+lat_b)/2)), lat_a-lat_b)


def build_graph(extracts):
    coords = []
    by_osm_id = {}
    edges = {}
    way_ids = set()
    for path in extracts:
        ways = json.loads(path.read_text())
        for osm_id, (name, fast, nodes) in ways.items():
            if osm_id in way_ids:
                continue
            way_ids.add(osm_id)
            path_indices = []
            for node_id, longitude, latitude in nodes:
                if node_id not in by_osm_id:
                    by_osm_id[node_id] = len(coords)
                    coords.append((longitude, latitude))
                path_indices.append(by_osm_id[node_id])
            for left, right in zip(path_indices, path_indices[1:]):
                if left == right:
                    continue
                distance = point_distance(coords[left], coords[right])
                if not 0 < distance < 12:
                    continue
                cost = distance * (1 if fast else 1.42)
                key = (min(left, right), max(left, right))
                if key not in edges or cost < edges[key][0]:
                    edges[key] = (cost, distance, name, fast)
    return coords, edges


def graph_with_stations(coords, edges, stations):
    vertices = len(coords)
    scaled = [[lon * .828, lat] for lon, lat in coords]
    tree = cKDTree(scaled)
    station_nodes = {}
    source_links = {}
    target_links = {}
    for name, station in stations.items():
        station_point = (station['lon'], station['lat'])
        point = (station_point[0] * .828, station_point[1])
        hits = tree.query_ball_point(point, r=.0105)
        distances = sorted((point_distance(station_point, coords[idx]), idx) for idx in hits)
        if not distances:
            continue
        outgoing = len(coords)
        incoming = outgoing + 1
        station_nodes[name] = (outgoing, incoming)
        coords.extend([station_point, station_point])
        closest = distances[0][0]
        for distance, idx in distances[:24]:
            if distance <= min(1.12, closest + .42):
                values = (.06 + 5 * distance, distance, '', False)
                source_links[outgoing, idx] = values
                target_links[idx, incoming] = values
    print(f'Graph: {vertices:,} vertices, {len(edges):,} edges, {len(station_nodes)} station connectors', flush=True)
    # A station has separate entry and exit vertices. The graph accepts a rail path
    # between its endpoints without permitting a shortcut via another station marker.
    directed = {**edges, **{(right, left): values for (left, right), values in edges.items()}, **source_links, **target_links}
    src, dst, weights = zip(*((left, right, values[0]) for (left, right), values in directed.items()))
    matrix = coo_matrix((weights, (src, dst)), shape=(len(coords), len(coords))).tocsr()
    return matrix, directed, station_nodes, vertices

def track_candidate(left, right, predecessors, costs, coords, edges, station_nodes, railway_vertex_count):
    first, last = station_nodes[left][0], station_nodes[right][1]
    if not np.isfinite(costs[last]):
        return None
    path = [last]
    current = last
    while current != first:
        current = int(predecessors[current])
        if current < 0:
            return None
        if current != first and current >= railway_vertex_count:
            return None
        path.append(current)
    path.reverse()
    if len(path) < 3:
        return None
    segments = [edges[a, b] for a, b in zip(path, path[1:])]
    length = sum(entry[1] for entry in segments)
    straight = point_distance(coords[first], coords[last])
    if straight < .65 or length > max(straight * 1.74 + 5, 13):
        return None
    names = Counter()
    for _, segment_km, name, _ in segments:
        if name:
            names[name] += segment_km
    railway_length = sum(entry[1] for entry in segments[1:-1])
    fast_length = sum(entry[1] for entry in segments if entry[3])
    line = LineString(coords[index] for index in path).simplify(.0015)
    return {
        'type': 'Feature',
        'properties': {
            'from': left, 'to': right, 'fidelity': 'mapped-track-candidate',
            'source': EXTRACTS, 'km': round(length, 2),
            'names': [name for name, km in names.most_common(3) if km >= 1],
            'fastShare': round(fast_length / railway_length, 3) if railway_length else 0,
            'stationSlackKm': round(max(segments[0][1], segments[-1][1]), 3),
        },
        'geometry': {'type': 'LineString', 'coordinates': [[round(x, 6), round(y, 6)] for x, y in line.coords]},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pbf', type=Path, nargs='+', required=True)
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--routes', type=Path, required=True)
    parser.add_argument('--geodata', type=Path, required=True)
    parser.add_argument('--dest', type=Path, required=True)
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(max_workers=min(4, len(args.pbf))) as executor:
        extracts = list(executor.map(extract, ((path, args.cache) for path in args.pbf)))
    coords, edges = build_graph(extracts)
    if not coords:
        raise ValueError('No OSM rail coordinates were available')
    stations = json.loads(args.geodata.read_text())['stations']
    matrix, edges, station_nodes, railway_vertex_count = graph_with_stations(coords, edges, stations)
    routes = json.loads(args.routes.read_text())['routes']
    pair_counts = Counter(tuple(sorted((a, b))) for r in routes for a, b in zip(r['stops'], r['stops'][1:]) if a != b)
    targets = defaultdict(list)
    for left, right in pair_counts:
        if left in station_nodes and right in station_nodes:
            targets[left].append(right)
    features = []
    matched_occurrences = 0
    for left, right_choices in sorted(targets.items()):
        costs, predecessors = dijkstra(matrix, directed=True, indices=station_nodes[left][0], return_predecessors=True, limit=930)
        for right in sorted(right_choices):
            match = track_candidate(left, right, predecessors, costs, coords, edges, station_nodes, railway_vertex_count)
            if match:
                features.append(match)
                matched_occurrences += pair_counts[left, right]
    temporary = args.dest.with_suffix('.tmp')
    temporary.write_text(json.dumps(features, ensure_ascii=False, separators=(',', ':')) + '\n')
    temporary.replace(args.dest)
    print(f'Track candidates: {len(features)}/{len(pair_counts)} station pairs, {matched_occurrences}/{sum(pair_counts.values())} occurrences', flush=True)


if __name__ == '__main__':
    main()
