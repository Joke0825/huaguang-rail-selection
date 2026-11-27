#!/usr/bin/env python3
"""Build the city outlines and configurable regional overlays for the internal SVG map."""

import argparse
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from runpy import run_path

from shapely import make_valid, orient_polygons, union_all
from shapely.geometry import MultiPolygon, Point, mapping, shape


SOURCE = 'https://geojson.cn/api/china/'
ATLAS_PAGE = 'https://geojson.cn/data/atlas/china'
PROVINCIAL_CITIES = {'北京', '天津', '上海', '重庆', '香港', '澳门'}
JING_JIN_JI = 'https://www.stats.gov.cn/zs/tjws/tjjc/202301/t20230101_1903368.html'
YANGTZE = 'https://www.mofcom.gov.cn/zcfb/zgdwjjmywg/art/2020/art_70ccef7eec404025998a122b83ebf3e0.html'
PEARL = 'https://www.moe.gov.cn/jyb_xxgk/moe_1777/moe_1778/201902/t20190219_369998.html'
CHENGYU_STATS = 'https://www.stats.gov.cn/zs/tjwh/tjkw/tjqk/zgxxb/202510/P020251015304863456793.pdf'
CHENGYU_PLAN = 'https://www.ndrc.gov.cn/fggz/fzzlgh/gjjzxgh/202112/t20211201_1306578.html'
CHONGQING_REALIGNMENT = 'https://www.cq.gov.cn/zwgk/zfxxgkml/szfwj/qtgw/202511/t20251107_15148513.html'

PEARL_CITIES = ['广州', '深圳', '珠海', '佛山', '惠州', '东莞', '中山', '江门', '肇庆']
YANGTZE_CORE = ['上海', '南京', '无锡', '常州', '苏州', '南通', '扬州', '镇江', '盐城', '泰州', '杭州', '宁波', '温州', '湖州', '嘉兴', '绍兴', '金华', '舟山', '台州', '合肥', '芜湖', '马鞍山', '铜陵', '安庆', '滁州', '池州', '宣城']
SICHUAN_CITIES = ['成都', '自贡', '泸州', '德阳', '绵阳', '遂宁', '内江', '乐山', '南充', '眉山', '宜宾', '广安', '达州', '雅安', '资阳']
CHONGQING_DISTRICTS = ['万州', '黔江', '涪陵', '渝中', '大渡口', '江北', '沙坪坝', '九龙坡', '南岸', '北碚', '渝北', '巴南', '长寿', '江津', '合川', '永川', '南川', '綦江', '潼南', '大足', '璧山', '铜梁', '荣昌', '开州', '梁平', '丰都', '垫江', '忠县', '云阳']

BASE_GEOGRAPHY = run_path(str(Path(__file__).with_name('build-geography.py')))
fetch = BASE_GEOGRAPHY['fetch']
wgs84 = BASE_GEOGRAPHY['wgs84']


def polygon_parts(geometry):
    if geometry.geom_type == 'Polygon':
        return [geometry]
    if hasattr(geometry, 'geoms'):
        return [part for child in geometry.geoms for part in polygon_parts(child)]
    return []


def polygonal(geometry):
    if not geometry.is_valid:
        geometry = make_valid(geometry)
    if geometry.geom_type in {'Polygon', 'MultiPolygon'} and not geometry.is_empty:
        return geometry
    polygons = polygon_parts(geometry)
    if not polygons:
        raise ValueError('No polygon remains after geometry repair')
    return union_all(polygons)


def raw_geometry(feature):
    geometry = feature['geometry']
    return polygonal(shape({'type': geometry['type'], 'coordinates': wgs84(geometry['coordinates'])}))


def simplify(geometry, tolerance):
    return orient_polygons(polygonal(geometry.simplify(tolerance, preserve_topology=True)))


def center(geometry, feature=None):
    coordinates = feature and feature['properties'].get('center')
    if coordinates:
        longitude, latitude = wgs84(coordinates)
        if geometry.covers(Point(longitude, latitude)):
            return [round(longitude, 4), round(latitude, 4)]
    point = max(polygon_parts(geometry), key=lambda part: part.area).representative_point()
    return [round(point.x, 4), round(point.y, 4)]


def city_feature(feature, province, geometry):
    properties = feature['properties']
    province_name = province['properties']['name']
    province_code = province['properties']['code']
    geometry = simplify(geometry, .011 if properties['level'] == 2 else .009)
    return {
        'type': 'Feature',
        'id': properties['code'],
        'properties': {
            'name': properties['name'], 'fullname': properties['fullname'],
            'province': province_name, 'provinceName': province_name, 'provinceCode': province_code,
            'code': properties['code'], 'level': properties['level'],
            'labelCenter': center(geometry, feature),
        },
        'geometry': mapping(geometry),
    }


def region(identifier, name, purpose, color, label, province_names, city_names, geometries, source=None):
    combined = polygonal(union_all(geometries, grid_size=.001))
    geometry = simplify(combined, .012)
    if not geometry.covers(Point(label)):
        raise ValueError(f'Label center for {name} is outside its geometry: {label}')
    return {
        'id': identifier, 'name': name, 'geometry': mapping(geometry), 'purpose': purpose,
        'color': color, 'opacity': .16, 'defaultVisible': False, 'labelCenter': label,
        'memberProvinces': province_names, 'memberCities': city_names,
        **({'source': source} if source else {}),
    }


def make_regions(provinces, subregions):
    city_groups = [('广东', PEARL_CITIES), ('四川', SICHUAN_CITIES)]
    city_shapes = {
        province: {name: subregions[province][name][1] for name in names}
        for province, names in city_groups
    }
    # A current atlas snapshot may show 江北 and 渝北 under their successor 两江新区.
    # The official monitoring scope includes the predecessor districts and 北碚, so
    # the new unit and the remaining 北碚 together preserve the represented extent.
    chongqing = subregions['重庆']
    cq_shapes = dict.fromkeys(
        name if name in chongqing else '两江'
        for name in CHONGQING_DISTRICTS
    )
    unexpected = [name for name in CHONGQING_DISTRICTS if name not in chongqing and name not in {'江北', '渝北'}]
    if unexpected:
        raise ValueError(f'Missing Chongqing districts: {unexpected}')
    chengyu_shapes = [entry for entry in city_shapes['四川'].values()]
    chengyu_shapes.extend(chongqing[alias][1] for alias in cq_shapes)
    simple = [
        ('jing-jin-ji', '京津冀圈', '按京津冀协同发展区域口径，涵盖北京、天津、河北全域。', '#9162c9', [115.9, 39.05], ['北京', '天津', '河北'], JING_JIN_JI),
        ('yangtze-river-delta', '长三角', '按一体化规划范围，涵盖沪苏浙皖全域。规划另定义 27 城中心区。', '#318bb5', [119.35, 31.0], ['上海', '江苏', '浙江', '安徽'], YANGTZE),
        ('south-china', '华南', '本页选线展示范围为广东、广西、海南及香港、澳门，可与珠三角重叠。', '#48a675', [109.58, 23.63], ['广东', '广西', '海南', '香港', '澳门'], ATLAS_PAGE),
        ('north-china', '华北', '本页选线展示范围为北京、天津、河北、山西和内蒙古，可与京津冀圈重叠。', '#6576c4', [110.38, 40.4], ['北京', '天津', '河北', '山西', '内蒙古'], ATLAS_PAGE),
        ('central-china', '华中', '本页选线展示范围为河南、湖北、湖南三省。', '#da705e', [112.43, 31.45], ['河南', '湖北', '湖南'], ATLAS_PAGE),
    ]
    regions = {
        identifier: region(identifier, name, purpose, color, label, names, [], [provinces[province] for province in names], source)
        for identifier, name, purpose, color, label, names, source in simple
    }
    regions['yangtze-river-delta']['coreMemberCities'] = YANGTZE_CORE
    regions['pearl-river-delta'] = region(
        'pearl-river-delta', '珠三角', '按珠三角九市行政范围，涵盖广州、深圳、珠海、佛山、惠州、东莞、中山、江门、肇庆。',
        '#d49940', [113.4, 23.1], ['广东'], PEARL_CITIES, list(city_shapes['广东'].values()), PEARL,
    )
    regions['chengdu-chongqing'] = region(
        'chengdu-chongqing', '成渝地区双城经济圈', '第七个区域默认采用成渝地区双城经济圈。采用国家统计监测口径，涵盖四川 15 市和重庆 29 区县。',
        '#499da2', [105.23, 29.85], ['四川', '重庆'], SICHUAN_CITIES, chengyu_shapes, CHENGYU_STATS,
    )
    regions['chengdu-chongqing']['memberDistricts'] = CHONGQING_DISTRICTS
    regions['chengdu-chongqing']['sources'] = [CHENGYU_STATS, CHONGQING_REALIGNMENT]
    order = ['jing-jin-ji', 'yangtze-river-delta', 'pearl-river-delta', 'south-china', 'north-china', 'central-china', 'chengdu-chongqing']
    return [regions[identifier] for identifier in order]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--dest', type=Path, required=True)
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    preview = fetch(args.cache, '100000.json', SOURCE + '100000.json')
    province_features = [f for f in preview['features'] if f['geometry']['type'] in {'Polygon', 'MultiPolygon'} and f['properties']['code'].isdigit()]
    provinces = {f['properties']['name']: raw_geometry(f) for f in province_features}

    def fetch_province(feature):
        filename = feature['properties']['code'] + '.json'
        return fetch(args.cache, filename, SOURCE + filename)['features']

    with ThreadPoolExecutor(max_workers=8) as executor:
        subdivisions = list(executor.map(fetch_province, province_features))

    city_features = []
    subregions = {}
    for province, divisions in zip(province_features, subdivisions):
        name = province['properties']['name']
        geometry_by_feature = [(feature, raw_geometry(feature)) for feature in divisions]
        subregions[name] = {feature['properties']['name']: (feature, geometry) for feature, geometry in geometry_by_feature}
        if name in PROVINCIAL_CITIES:
            city_features.append(city_feature(province, province, provinces[name]))
        else:
            city_features.extend(city_feature(feature, province, geometry) for feature, geometry in geometry_by_feature)
    regions = make_regions(provinces, subregions)
    sources = [
        {'name': 'GeoJSON.cn 中国地图数据集（源自腾讯地图）', 'url': ATLAS_PAGE, 'note': '近似统一到 WGS84 并简化。这一底图用于内部选线预览，目前未核实公开授权或适用审图版本。'},
        {'name': '国家统计局京津冀协同发展统计监测范围', 'url': JING_JIN_JI},
        {'name': '长江三角洲区域一体化发展规划纲要', 'url': YANGTZE},
        {'name': '粤港澳大湾区发展规划纲要所列珠三角九市', 'url': PEARL},
        {'name': '国家统计部门成渝地区双城经济圈监测口径', 'url': CHENGYU_STATS},
        {'name': '重庆市部分行政区划调整公告', 'url': CHONGQING_REALIGNMENT, 'note': '两江新区与调整后的北碚区合并，保持原江北、渝北、北碚的统计范围。'},
        {'name': '成渝地区双城经济圈建设规划纲要', 'url': CHENGYU_PLAN, 'note': '规划范围比本图采用的统计监测范围更细，具体差异见地理数据来源。'},
    ]
    result = {
        'cities': {'type': 'FeatureCollection', 'features': city_features},
        'regions': regions, 'sources': sources,
    }
    args.dest.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.dest.with_suffix('.json.tmp')
    temporary.write_text(json.dumps(result, ensure_ascii=False, separators=(',', ':')) + '\n')
    temporary.replace(args.dest)
    print(f'{len(provinces)} provincial units, {len(city_features)} city-level geometries, {len(regions)} regional overlays')


if __name__ == '__main__':
    main()
