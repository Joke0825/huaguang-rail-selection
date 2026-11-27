#!/usr/bin/env python3
"""Build the SVG map's offline GeoJSON and station index from cached public inputs."""

import argparse
import collections
import json
from hashlib import sha256
import math
import pathlib
import urllib.request

from shapely.geometry import Point, mapping, shape
from shapely.prepared import prep


SNAPSHOT = 'https://raw.githubusercontent.com/Yoshi177/China_Railway_GIS/c03a3587743a38cb1b612c306f2e238063fbc898/stations.geojson'
ATLAS = 'https://geojson.cn/api/china/100000.json'
HENAN = 'https://geojson.cn/api/china/410000.json'
OSM = 'https://www.openstreetmap.org/copyright'
OFFICIAL_STATIONS = 'https://kyfw.12306.cn/otn/resources/js/framework/station_name.js'

# Keep the workbook's spelling as the lookup key. These aliases describe map matches,
# not a rewrite of the imported timetable. Unclear aliases stay in the issue report.
ALIASES = {
    '內黄': ('内黄', '字形异写'),
    '濰坊': ('潍坊', '繁体字'),
    '淄愽': ('淄博', '字形异写'),
    '茘波': ('荔波', '字形异写'),
    '淑浦南': ('溆浦南', '站序及铁路车站名匹配'),
    '鹩壁东': ('鹤壁东', '站序及铁路车站名匹配'),
    '黄河风景区': ('黄河景区', '线路相同，历史地名异写'),
    '五府山北': ('五府山', '按上饶至武夷山北的站序匹配，源表站名待复核'),
    '萃县': ('莘县', '按聊城西至新乡东的站序匹配，源表站名待复核'),
    '郏阳': ('郏县', '按长葛北至平顶山西的站序匹配，源表站名待复核'),
    '建瓯市': ('建瓯西', '按延平至南平市的站序匹配，源表站名待复核'),
    '新多东': ('新乡东', '按新乡南至卫辉南的站序匹配，源表站名待复核'),
}

# OSM source records selected after inspection against the surrounding stops.
OSM_CHOICES = {
    '定州东': 8401357513,
    '海阳': 11247677912,
    '禹州': 5575721522,
    '苏州南': 10120264001,
    '郏县': 5575721523,
}


def fetch(cache, name, url):
    destination = cache / name
    if not destination.exists():
        with urllib.request.urlopen(url, timeout=30) as response:
            destination.write_bytes(response.read())
    return json.loads(destination.read_text())


def gcj_offset(longitude, latitude):
    # Inversion of the GCJ offset. Keep approximate preview boundaries independent
    # of the original OSM station coordinates.
    x, y = longitude - 105, latitude - 35
    lat = -100 + 2*x + 3*y + .2*y*y + .1*x*y + .2*math.sqrt(abs(x))
    lon = 300 + x + 2*y + .1*x*x + .1*x*y + .1*math.sqrt(abs(x))
    lat += (20*math.sin(6*x*math.pi) + 20*math.sin(2*x*math.pi) + 20*math.sin(y*math.pi) + 40*math.sin(y/3*math.pi) + 160*math.sin(y/12*math.pi) + 320*math.sin(y*math.pi/30))*2/3
    lon += (20*math.sin(6*x*math.pi) + 20*math.sin(2*x*math.pi) + 20*math.sin(x*math.pi) + 40*math.sin(x/3*math.pi) + 150*math.sin(x/12*math.pi) + 300*math.sin(x/30*math.pi))*2/3
    radians = math.radians(latitude)
    eccentricity = .006693421622965943
    sphere = 1 - eccentricity * math.sin(radians) ** 2
    dlat = lat * 180 / ((6378245 * (1-eccentricity)) / (sphere**1.5) * math.pi)
    dlon = lon * 180 / (6378245 / math.sqrt(sphere) * math.cos(radians) * math.pi)
    return dlon, dlat


def wgs84(coordinates):
    if coordinates and isinstance(coordinates[0], (int, float)):
        old_lon, old_lat = coordinates[:2]
        lon, lat = old_lon, old_lat
        for _ in range(3):
            dlon, dlat = gcj_offset(lon, lat)
            lon, lat = old_lon - dlon, old_lat - dlat
        return (round(lon, 5), round(lat, 5))
    return [wgs84(child) for child in coordinates]


def province_feature(feature):
    properties = feature['properties']
    converted = {
        'type': feature['geometry']['type'],
        'coordinates': wgs84(feature['geometry']['coordinates']),
    }
    geometry = shape(converted).simplify(.013, preserve_topology=True)
    name = properties.get('name', '')
    output = {'name': name, 'code': properties.get('code'), 'fullname': properties.get('fullname', name)}
    if properties.get('center'):
        output['center'] = wgs84(properties['center'])
    return {'type': 'Feature', 'properties': output, 'geometry': mapping(geometry)}


def station_index(snapshot):
    index = collections.defaultdict(list)
    for feature in snapshot['features']:
        props = feature['properties']
        name = props.get('name_zh')
        if not name:
            continue
        name = name.removesuffix('站')
        longitude, latitude = feature['geometry']['coordinates'][:2]
        if 72 <= longitude <= 137 and 17 <= latitude <= 54:
            index[name].append({
                'lon': longitude, 'lat': latitude, 'name': name,
                'source': f'https://www.openstreetmap.org/node/{props["osm_id"]}',
                'fidelity': 'mapped-station', 'osmId': props['osm_id'],
            })
    return index


def station_data(required, index, cities, additions, provinces, henan_cities):
    stations, missing = {}, []
    aliases = []
    areas = [(f['properties'], prep(shape(f['geometry']))) for f in provinces if f['geometry']['type'] in ('Polygon', 'MultiPolygon')]
    henan_areas = [(f['properties'], prep(shape(f['geometry']))) for f in henan_cities]
    for raw_name in required:
        name, detail = ALIASES.get(raw_name, (raw_name, ''))
        candidates = index.get(name, [])
        chosen = additions.get(raw_name) or additions.get(name)
        if not chosen:
            reference = OSM_CHOICES.get(name)
            if reference:
                chosen = next((item for item in candidates if item['osmId'] == reference), None)
            elif len(candidates) == 1:
                chosen = candidates[0]
        if not chosen:
            missing.append(raw_name)
            continue
        mapping_fields = cities.get(name, {})
        station = {**chosen}
        for key in ('city', 'province'):
            if mapping_fields.get(key):
                station.setdefault(key, mapping_fields[key])
        point = Point(station['lon'], station['lat'])
        if not station.get('province'):
            match = next((properties for properties, area in areas if area.covers(point)), None)
            if match:
                station['province'] = match['fullname']
        if not station.get('city') and station.get('province') == '河南省':
            match = next((properties for properties, area in henan_areas if area.covers(point)), None)
            if match:
                station['city'] = match['fullname']
        if detail:
            station['matchNote'] = detail
            station['fidelity'] = 'station-alias'
            aliases.append({'name': raw_name, 'station': name, 'detail': detail})
        stations[raw_name] = station
    corrections = json.loads(pathlib.Path(__file__).with_name('station-area-corrections.json').read_text())
    for name, fields in corrections.items():
        if name in stations:
            stations[name].update(fields)
    return stations, missing, aliases


def corridor_ids(features):
    for feature in features:
        props = feature['properties']
        key = [props['from'], props['to'], props.get('fidelity'), props.get('routeIds', [])]
        label = json.dumps(key, ensure_ascii=False, separators=(',', ':'))
        feature['id'] = 'rail-' + sha256(label.encode()).hexdigest()[:16]
    return features


def route_verifications(routes, corridors):
    catalogue = json.loads(pathlib.Path(__file__).with_name('corridor-verifications.json').read_text())
    route_by_id = {route['id']: route for route in routes}
    by_pair = {tuple(sorted((f['properties']['from'], f['properties']['to']))): f for f in corridors}
    verified = []
    for check in catalogue:
        route = route_by_id.get(check['routeId'])
        if not route or route['stops'] != check['stops']:
            continue
        pairs = list(zip(check['stops'], check['stops'][1:]))
        features = [by_pair.get(tuple(sorted(pair))) for pair in pairs]
        checks = zip(features, check['segmentNames'], check['segmentKm'])
        if not all(f and set(names).issubset(f['properties']['names']) and abs(f['properties']['km'] - km) < .5 for f, names, km in checks):
            continue
        for (start, end), feature in zip(pairs, features):
            coordinates = feature['geometry']['coordinates']
            properties = {
                **feature['properties'],
                'from': start, 'to': end,
                'verified': True, 'fidelity': 'route-corridor-verified',
                'routeIds': [route['id']], 'verifiedStops': check['stops'], 'verificationScope': check['scope'],
                'verificationSources': check['sources'],
            }
            if feature['properties']['from'] != start:
                coordinates = list(reversed(coordinates))
            verified.append({**feature, 'properties': properties, 'geometry': {'type': 'LineString', 'coordinates': coordinates}})
    return verified


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=pathlib.Path, required=True)
    parser.add_argument('--routes', type=pathlib.Path, required=True)
    parser.add_argument('--dest', type=pathlib.Path, required=True)
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    routes = json.loads(args.routes.read_text())['routes']
    required = sorted({station for route in routes for station in route['stops']})
    preview = fetch(args.cache, 'china-100000.json.json', ATLAS)
    henan = fetch(args.cache, 'china-410000.json.json', HENAN)
    snapshot = fetch(args.cache, 'stations-yoshi.json', SNAPSHOT)
    local_city_path = args.cache / 'station-city.json'
    cities = {}
    if local_city_path.exists():
        cities = {station['station_name']: station for station in json.loads(local_city_path.read_text())}
    official_path = args.cache / 'station_name.js'
    if official_path.exists():
        for block in official_path.read_text().split('@')[1:]:
            fields = block.split('|')
            if len(fields) > 7 and fields[7]:
                item = cities.setdefault(fields[1], {})
                item.setdefault('city', fields[7])
    additions_path = pathlib.Path(__file__).with_name('station-overrides.json')
    additions = json.loads(additions_path.read_text()) if additions_path.exists() else {}
    provinces = [province_feature(f) for f in preview['features']]
    henan_cities = [province_feature(f) for f in henan['features']]
    henan_geometry = next(f['geometry'] for f in provinces if f['properties']['name'] == '河南')
    stations, missing, aliases = station_data(required, station_index(snapshot), cities, additions, provinces, henan_cities)
    route_missing = collections.Counter(name for route in routes for name in route['stops'] if name in missing)
    corridors = []
    corridor_path = args.cache / 'corridors.json'
    if corridor_path.exists():
        corridors = json.loads(corridor_path.read_text())
    pair_counts = collections.Counter(tuple(sorted((a, b))) for route in routes for a, b in zip(route['stops'], route['stops'][1:]) if a != b)
    matched_pairs = {tuple(sorted((f['properties']['from'], f['properties']['to']))) for f in corridors}
    verified_corridors = route_verifications(routes, corridors)
    result = {
        'stations': stations,
        'provinces': {'type': 'FeatureCollection', 'features': provinces},
        'henanCities': {'type': 'FeatureCollection', 'features': henan_cities},
        'corridors': {'type': 'FeatureCollection', 'features': corridor_ids([*corridors, *verified_corridors])},
        'regions': [{
            'id': 'henan-core', 'name': '河南核心区域',
            'geometry': henan_geometry,
            'purpose': '以河南省行政范围作为可编辑的初始展示区域。',
        }],
        'sources': [
            {'name': '© OpenStreetMap contributors', 'url': OSM, 'license': 'ODbL 1.0'},
            {'name': 'OpenStreetMap France extracts', 'url': 'https://download.openstreetmap.fr/extracts/asia/china/', 'license': 'ODbL 1.0'},
            {'name': '铁路站点 OSM 索引快照', 'url': SNAPSHOT},
            {'name': '铁路 12306 车站名称及城市', 'url': OFFICIAL_STATIONS},
            {'name': 'Wikidata 车站坐标补充', 'url': 'https://www.wikidata.org/wiki/Wikidata:Licensing', 'license': 'CC0 1.0'},
            {'name': 'GeoJSON.cn 中国地图数据集（源自腾讯地图）', 'url': 'https://geojson.cn/data/atlas/china', 'license': '本地预览，公开发布前换用已明确授权及适用版本底图'},
        ],
        'summary': {
            'stationTokens': len(required), 'coordinateMatches': len(stations),
            'missingStations': missing, 'missingOccurrences': dict(route_missing.most_common()),
            'stationAliases': aliases, 'mappedCorridorCount': len(corridors),
            'verifiedRouteCount': len({r for f in verified_corridors for r in f['properties']['routeIds']}),
            'uniqueStationPairCount': len(pair_counts),
            'segmentOccurrences': sum(pair_counts.values()),
            'mappedSegmentOccurrences': sum(pair_counts[pair] for pair in matched_pairs),
            'projectionData': 'WGS 84 [lon, lat]',
        },
    }
    args.dest.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.dest.with_suffix('.json.tmp')
    temporary.write_text(json.dumps(result, ensure_ascii=False, separators=(',', ':')) + '\n')
    temporary.replace(args.dest)
    print(f'stations matched {len(stations)}/{len(required)}; real-track candidates {len(corridors)}')
    print('unmapped:', '、'.join(missing))


if __name__ == '__main__':
    main()
