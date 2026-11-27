export const normalizeQuery = (value) => String(value ?? '').normalize('NFKC').replace(/\s+/gu, '').toUpperCase();

export function searchRoutes(routes, query) {
  const term = normalizeQuery(query);
  if (!term) return routes;
  return routes.flatMap((route) => {
    const keys = [route.code, ...(route.aliases ?? [])].map(normalizeQuery);
    const names = normalizeQuery([route.from, route.to, ...(route.stops ?? [])].join(' '));
    const rank = keys.includes(term) ? 0 : keys.some((key) => key.startsWith(term)) ? 1 :
      keys.some((key) => key.includes(term)) ? 2 : names.includes(term) ? 3 : -1;
    return rank < 0 ? [] : [{ route, rank }];
  }).sort((a, b) => a.rank - b.rank).map(({ route }) => route);
}

const degrees = Math.PI / 180;
const firstParallel = 25 * degrees;
const secondParallel = 47 * degrees;
const latitudeTerm = (lat) => Math.tan(Math.PI / 4 + lat / 2);
const conicN = Math.log(Math.cos(firstParallel) / Math.cos(secondParallel)) /
  Math.log(latitudeTerm(secondParallel) / latitudeTerm(firstParallel));
const conicF = Math.cos(firstParallel) * latitudeTerm(firstParallel) ** conicN / conicN;
const referenceRadius = conicF / latitudeTerm(34 * degrees) ** conicN;

export function project([lon, lat]) {
  const rho = conicF / latitudeTerm(Math.max(-89.9, Math.min(89.9, lat)) * degrees) ** conicN;
  const theta = conicN * (lon - 105) * degrees;
  return [450 + 1120 * rho * Math.sin(theta), 325 + 1120 * (rho * Math.cos(theta) - referenceRadius)];
}

export function coordinatesOf(station) {
  const lon = station?.lon;
  const lat = station?.lat;
  return Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90 ? [lon, lat] : null;
}

const edgeKey = (from, to) => JSON.stringify([from, to]);
const geometryCache = new WeakMap();
function nearStation(point, station) {
  const actual = coordinatesOf(station);
  if (!actual) return false;
  const longitudeScale = Math.cos(actual[1]*degrees);
  return Math.hypot((point[0]-actual[0])*longitudeScale,point[1]-actual[1])*111.2 <= 2;
}

function corridorIndex(geo) {
  if (geometryCache.has(geo)) return geometryCache.get(geo);
  const index = new Map();
  for (const feature of geo.corridors?.features ?? []) {
    const { from, to, verified, fidelity, routeIds, verifiedStops } = feature.properties ?? {};
    const kind = verified === true ? 'verified' : fidelity === 'mapped-track-candidate' ? 'mapped' : null;
    const points = feature.geometry?.coordinates;
    if (!(from && to && kind && feature.geometry?.type === 'LineString' && points?.length > 1)) continue;
    if (!points.every((p) => Array.isArray(p) && coordinatesOf({lon:p[0],lat:p[1]}))) continue;
    if (!nearStation(points[0],geo.stations?.[from]) || !nearStation(points.at(-1),geo.stations?.[to])) continue;
    for (const [a, b, coordinates] of [[from, to, points], [to, from, [...points].reverse()]]) {
      const key = edgeKey(a, b);
      const candidates = index.get(key) ?? [];
      candidates.push({coordinates, routeIds, kind, verifiedStops});
      index.set(key, candidates);
    }
  }
  geometryCache.set(geo, index);
  return index;
}

export function routeGeometry(route, geo) {
  const stops = route.stops ?? [];
  const segments = [];
  const missing = [...new Set(stops.filter((name) => !coordinatesOf(geo.stations?.[name])))];
  if (route.endpointConflict || stops[0] !== route.from || stops.at(-1) !== route.to || stops.length < 2) {
    return { status: 'conflict', segments, missing };
  }
  const index = corridorIndex(geo);
  for (let i = 1; i < stops.length; i += 1) {
    const from = stops[i - 1];
    const to = stops[i];
    const a = coordinatesOf(geo.stations?.[from]);
    const b = coordinatesOf(geo.stations?.[to]);
    if (!a || !b) continue;
    const candidates = (index.get(edgeKey(from, to)) ?? []).filter((edge) =>
      !Array.isArray(edge.verifiedStops) || (edge.verifiedStops.length === stops.length &&
        edge.verifiedStops.every((station, index) => station === stops[index])));
    const exact = candidates.filter((edge) => edge.routeIds?.includes(route.id));
    const general = candidates.filter((edge) => !edge.routeIds?.length);
    const eligible = exact.length ? exact : general;
    const confirmed = eligible.filter((edge) => edge.kind === 'verified');
    const edge = confirmed.length === 1 ? confirmed[0] : eligible.length === 1 ? eligible[0] : null;
    segments.push({ from, to, kind: edge?.kind ?? 'schematic', coordinates: edge?.coordinates ?? [a, b] });
  }
  const status = missing.length ? 'incomplete' :
    segments.some((segment) => segment.kind === 'schematic') ? 'schematic' :
    segments.some((segment) => segment.kind === 'mapped') ? 'mapped' : 'verified';
  return { status, segments, missing };
}

export const cityKey = (name) => String(name ?? '').normalize('NFKC').trim().replace(/市$/u,'');

export function groupStats(routes, geo) {
  const names = new Set(routes.flatMap((route) => route.stops ?? []));
  const cities = new Set([...names].map((name) => cityKey(geo.stations?.[name]?.city)).filter(Boolean));
  const unmapped = [...names].filter((name) => !coordinatesOf(geo.stations?.[name])).length;
  const distinct = new Set([...names].map((name) => geo.stations?.[name]?.name || name));
  return { routes: routes.length, stations: distinct.size, cities: cities.size, unmapped };
}

export const STATUS = {
  verified: { label: '线路走向已核对', tone: 'good', description: '此车次全部区段的线路级走向均已核对，站序取自交路表。' },
  mapped: { label: '铁路走向参考', tone: 'note', description: '由公开铁路轨道推导，待按车次实跑走向核验。' },
  schematic: { label: '站序示意', tone: 'note', description: '虚线按实际车站坐标及经停顺序绘制，表示方向和停站关系。' },
  incomplete: { label: '坐标待补', tone: 'warn', description: '地图保留缺失区段。' },
  conflict: { label: '站序待核', tone: 'warn', description: '始终站或站序存在冲突，核对后可显示。' },
};

export function uniqueRoutePoints(routes, geo) {
  const stationNames = new Set(routes.flatMap((route) => route.stops ?? []));
  return [...stationNames].map((name) => coordinatesOf(geo.stations?.[name])).filter(Boolean);
}

export function provinceKey(name) {
  return String(name ?? '').normalize('NFKC').trim()
    .replace(/维吾尔自治区|回族自治区|壮族自治区|特别行政区|自治区|省$|市$/gu,'');
}

export function groupRouteAreas(routes, stations, {includeAliases=false} = {}) {
  const provinces = new Map();
  for (const route of routes) {
    for (const name of route.stops ?? []) {
      const station = stations?.[name];
      const province = provinceKey(station?.province);
      const city = cityKey(station?.city);
      if (!province && !city) continue;
      if (!provinces.has(province)) provinces.set(province, new Set());
      if (city) provinces.get(province).add(city);
      if (includeAliases && Array.isArray(station?.cityAliases)) {
        for (const alias of station.cityAliases.map(cityKey).filter(Boolean)) provinces.get(province).add(alias);
      }
    }
  }
  return provinces;
}

export function matchesRouteArea(areas, province, city) {
  if (province) return areas.has(province) && (!city || areas.get(province).has(city));
  return !city || [...areas.values()].some((cities) => cities.has(city));
}
