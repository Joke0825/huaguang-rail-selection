#!/usr/bin/env python3
"""Convert the supplied conventional-train workbook and source station snapshot.

Example: python build-conventional.py WORKBOOK STATION_GEOJSON STATION_NAMES_JS
Run from any directory. Requires openpyxl; input files are never modified.
"""
import collections
import datetime
import json
import pathlib
import re
import sys

import openpyxl

ROOT = pathlib.Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from importer import _aliases, _code_key
SNAPSHOT = 'https://raw.githubusercontent.com/Yoshi177/China_Railway_GIS/c03a3587743a38cb1b612c306f2e238063fbc898/stations.geojson'

# Shenzhen railway station is on the mainland side of a simplified border.
# The 12306 station record identifies its city as Shenzhen; the polygon
# incorrectly places this point in Hong Kong due to boundary simplification.
AREA_CORRECTIONS = {'深圳': {'province': '广东', 'city': '深圳'}}

def route_aliases(code):
    return _aliases(_code_key(code))

def dump(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')

def time_string(value):
    return value.strftime('%H:%M') if isinstance(value, (datetime.time, datetime.datetime)) else str(value or '')

def serialize(value):
    if isinstance(value, (datetime.time, datetime.datetime, datetime.date)):
        return value.isoformat()
    return value

def city_areas():
    """Use the same approximate administrative polygons as the application's map."""
    data = json.loads((ROOT / 'data/administrative.json').read_text())
    areas = []
    for feature in data['cities']['features']:
        geometry = feature.get('geometry') or {}
        coords = geometry.get('coordinates', [])
        polygons = [coords] if geometry.get('type') == 'Polygon' else coords if geometry.get('type') == 'MultiPolygon' else []
        for polygon in polygons:
            if not polygon or not polygon[0]:
                continue
            ring = polygon[0]
            xs, ys = zip(*[(p[0], p[1]) for p in ring])
            areas.append((min(xs), min(ys), max(xs), max(ys), polygon, feature['properties']))
    return areas

def inside_ring(x, y, ring):
    inside = False
    previous = ring[-1]
    for current in ring:
        x1, y1 = previous[:2]
        x2, y2 = current[:2]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
        previous = current
    return inside

def find_area(lon, lat, areas):
    for x1, y1, x2, y2, polygon, props in areas:
        if x1 <= lon <= x2 and y1 <= lat <= y2 and inside_ring(lon, lat, polygon[0]) and not any(inside_ring(lon, lat, ring) for ring in polygon[1:]):
            return props
    return {}

def main():
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    workbook_path, snapshot_path, official_path = map(pathlib.Path, sys.argv[1:])
    geo = json.loads((ROOT / 'data/geo.json').read_text())
    index = collections.defaultdict(list)
    for feature in json.loads(snapshot_path.read_text())['features']:
        props = feature.get('properties', {})
        name = (props.get('name_zh') or '').removesuffix('站')
        coord = feature.get('geometry', {}).get('coordinates', [])
        if name and len(coord) >= 2 and 72 <= coord[0] <= 137 and 17 <= coord[1] <= 54:
            index[name].append(feature)
    official = {}
    for block in official_path.read_text().split('@')[1:]:
        fields = block.split('|')
        if len(fields) > 7 and fields[1] and fields[7]:
            official[fields[1]] = fields[7]
    sheet = openpyxl.load_workbook(workbook_path, data_only=True, read_only=True).active
    rows = list(sheet.values)
    headers = [str(v or '') for v in rows[0]]
    groups, routes, issues = [], [], []
    group = None
    for row_number, raw in enumerate(rows[1:], start=2):
        if isinstance(raw[0], int):
            group = {'id': raw[0], 'name': str(raw[1] or '').replace('\n', ' / '), 'routeCount': 0,
                     'routeIds': [], 'provinces': [p.strip() for p in str(raw[9] or '').split('、') if p.strip()],
                     'cities': [], 'corridors': [], 'trainType': '', 'trainCount': raw[8],
                     'quarterPassengersTenThousands': raw[11], 'halfYearPassengersTenThousands': raw[12],
                     'yearPassengersTenThousands': raw[13]}
            groups.append(group)
        if not raw[3] or not raw[10] or not group:
            continue
        stops = [s.strip() for s in re.split(r'[-－—–]', str(raw[10])) if s.strip()]
        code = str(raw[3]).strip()
        route_id = code.replace('/', '-')
        journey = str(raw[2] or '')
        duration = str(raw[6] or '')
        hours = re.search(r'(\d+)小时', duration)
        minutes = re.search(r'(\d+)分', duration)
        depart, arrive = time_string(raw[4]), time_string(raw[5])
        day_offset = 0
        if depart and hours:
            dep_h, dep_m = map(int, depart.split(':'))
            elapsed = int(hours.group(1)) * 60 + (int(minutes.group(1)) if minutes else 0)
            day_offset = (dep_h * 60 + dep_m + elapsed) // 1440
        elif depart and arrive and arrive < depart:
            day_offset = 1
        route = {'id': route_id, 'code': code, 'aliases': route_aliases(code), 'group': group['id'],
                 'from': journey.split('-')[0], 'to': journey.split('-')[-1], 'depart': depart,
                 'arrive': arrive, 'duration': duration, 'arrivalDayOffset': day_offset,
                 'stops': stops, 'km': raw[7], 'passengers': None, 'provinces': group['provinces'],
                 'cities': [], 'corridors': [], 'trainType': '', 'row': row_number, 'issues': [],
                 'endpointConflict': False,
                 'raw': {key: serialize(val) for key, val in zip(headers, raw)}}
        if stops and (route['from'] != stops[0] or route['to'] != stops[-1]):
            route['endpointConflict'] = True
            route['issues'].append('运行交路与经停站首末站不一致，保留源表。')
        routes.append(route)
        group['routeIds'].append(route_id)
        group['routeCount'] += 1
    required = sorted({s for route in routes for s in route['stops']})
    stations, missing, ambiguous = {}, [], {}
    areas = city_areas()
    for name in required:
        if name in geo['stations']:
            stations[name] = geo['stations'][name]
            continue
        candidates = index[name]
        if len(candidates) != 1:
            missing.append(name)
            if candidates:
                ambiguous[name] = [{'osmId': f['properties'].get('osm_id'), 'coordinates': f['geometry']['coordinates']} for f in candidates]
            continue
        feature = candidates[0]
        lon, lat = feature['geometry']['coordinates'][:2]
        osm_id = feature['properties'].get('osm_id')
        item = {'name': name, 'lon': lon, 'lat': lat, 'source': f'https://www.openstreetmap.org/node/{osm_id}',
                'osmId': osm_id, 'fidelity': 'mapped-station'}
        area = find_area(lon, lat, areas)
        if area.get('provinceName'):
            item['province'] = area['provinceName']
        if area.get('name'):
            item['city'] = area['name']
        elif name in official:
            item['city'] = official[name]
        if not item.get('province') and item.get('city'):
            provinces = {entry[5].get('provinceName') for entry in areas if entry[5].get('name') == item['city']} - {None}
            if len(provinces) == 1:
                item['province'] = provinces.pop()
        item.update(AREA_CORRECTIONS.get(name, {}))
        if name in AREA_CORRECTIONS:
            item['areaNote'] = '12306 所属城市与车站地理位置确认；修正简化边界造成的误判。'
        stations[name] = item
    coverage_conflicts = []
    for route in routes:
        route['cities'] = list(dict.fromkeys(stations[s].get('city', '').removesuffix('市') for s in route['stops'] if s in stations and stations[s].get('city')))
        route_missing = [s for s in route['stops'] if s in missing]
        if route_missing:
            route['issues'].append('以下车站缺少唯一坐标：' + '、'.join(route_missing))
        def province_key(value):
            return re.sub(r'(维吾尔自治区|壮族自治区|回族自治区|特别行政区|省|市)$', '', value or '')
        listed_provinces = {province_key(p) for p in route['provinces']}
        conflicts = [(s, stations[s].get('province')) for s in route['stops'] if s in stations and stations[s].get('province') and province_key(stations[s]['province']) not in listed_provinces]
        if conflicts:
            coverage_conflicts.append({'routeId': route['id'], 'stations': [{'name': name, 'province': province} for name, province in conflicts]})
            route['issues'].append('经停站所属省份与源表覆盖省份不一致，请核对：' + '、'.join(name + '（' + province + '）' for name, province in conflicts))
        if route['issues']:
            issues.append({'routeId': route['id'], 'code': route['code'], 'row': route['row'], 'messages': route['issues']})
    for group in groups:
        group['cities'] = list(dict.fromkeys(c for route in routes if route['group'] == group['id'] for c in route['cities']))
    summary = {'sourceName': workbook_path.name, 'worksheet': sheet.title, 'routeCount': len(routes),
               'groupCount': len(groups), 'stationCount': len(required), 'issueCount': len(issues),
               'note': '普铁数据按源表交路和站序导入；客流及列数为资源组数据，未分配给单个车次。'}
    dump(ROOT / 'data/conventional.json', {'routes': routes, 'groups': groups, 'summary': summary, 'issues': issues})
    dump(ROOT / 'data/conventional-geo.json', {'stations': stations, 'corridors': {'type': 'FeatureCollection', 'features': []},
         'summary': {'stationTokens': len(required), 'coordinateMatches': len(stations), 'missingStations': missing,
                     'ambiguousStations': ambiguous, 'provinceCoverageConflicts': coverage_conflicts, 'mappedCorridorCount': 0,
                     'note': '仅站点坐标已匹配；站间连线是示意，不能视为实际铁路走向。'},
         'sources': [{'name': '铁路站点 OSM 索引快照', 'url': SNAPSHOT},
                     {'name': '铁路 12306 车站名称及城市', 'url': 'https://kyfw.12306.cn/otn/resources/js/framework/station_name.js'}]})
    print(json.dumps({'routes': len(routes), 'groups': len(groups), 'stations': len(required), 'located': len(stations),
                      'missing': missing, 'ambiguous': ambiguous}, ensure_ascii=False))

if __name__ == '__main__':
    main()
