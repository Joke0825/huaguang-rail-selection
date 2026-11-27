import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeQuery, searchRoutes, routeGeometry, project, groupStats } from '../core.mjs';

const route = { id: 'D7851-4', code: 'D7851/4', aliases: ['D7851','D7854'], from: '焦作', to: '郑州东', stops: ['焦作','郑州','郑州东'] };
const stations = {
  焦作: {lon: 113.24,lat: 35.21,city:'焦作'},
  郑州: {lon: 113.65,lat: 34.75,city:'郑州'},
  郑州东: {lon: 113.74,lat: 34.76,city:'郑州'},
};
const feature = {
  type:'Feature',
  properties:{from:'郑州',to:'焦作',verified:true},
  geometry:{type:'LineString',coordinates:[[113.65,34.75],[113.44,35.02],[113.24,35.21]]},
};
test('full-width aliases rank ahead of matching prefixes and select each record once', () => {
  const longer = {...route, id:'longer', code:'D78540', aliases:['D78540']};
  assert.equal(normalizeQuery(' ｄ７８５４ '), 'D7854');
  assert.deepEqual(searchRoutes([longer,route], ' ｄ７８５４ ').map(r=>r.id), ['D7851-4','longer']);
  assert.equal(searchRoutes([route], 'D7851 / 4').length,1);
});
test('verified edges use directed geometry, and preserve separate station-only segments', () => {
  const model = routeGeometry(route,{stations,corridors:{features:[feature]}});
  assert.equal(model.status,'schematic');
  assert.equal(model.segments[0].kind,'verified');
  assert.deepEqual(model.segments[0].coordinates[0],[113.24,35.21]);
  assert.equal(model.segments[1].kind,'schematic');
});
test('missing coordinates and endpoint conflicts never get quietly skipped', () => {
  const model=routeGeometry(route,{stations:{焦作:stations.焦作,郑州东:stations.郑州东}});
  assert.equal(model.status,'incomplete');
  assert.deepEqual(model.missing,['郑州']);
  assert.equal(model.segments.length,0);
  assert.equal(routeGeometry({...route,endpointConflict:true},{stations}).status,'conflict');
});
test('map projection is east-right and north-up at the central meridian', () => {
  assert.ok(project([115,34])[0]>project([105,34])[0]);
  assert.ok(project([105,37])[1]<project([105,34])[1]);
});
test('city counts deduplicate different terminals of the same city', () => {
  assert.deepEqual(groupStats([route],{stations}),{routes:1,stations:3,cities:2,unmapped:0});
});
test('OSM track candidates follow reference geometry without claiming verification', () => {
  const candidate = {...feature, properties:{...feature.properties,verified:false,fidelity:'mapped-track-candidate'}};
  const stops = ['焦作','郑州'];
  const shortened = {...route,to:'郑州',stops};
  const model = routeGeometry(shortened,{stations,corridors:{features:[candidate]}});
  assert.equal(model.status,'mapped');
  assert.equal(model.segments[0].coordinates.length,3);
});
test('city statistics equate administrative suffix and short name', () => {
  const places = {...stations, 郑州东:{...stations.郑州东,city:'郑州市'}};
  assert.equal(groupStats([route],{stations:places}).cities,2);
});
test('a stale confirmed track is downgraded after an endpoint coordinate moves far away', () => {
  const relocated = {...stations, 郑州:{...stations.郑州,lon:110.2}};
  const model = routeGeometry(route,{stations:relocated,corridors:{features:[feature]}});
  assert.equal(model.segments[0].kind,'schematic');
});
test('a route-scoped verification follows its complete evidenced stop sequence', () => {
  const candidate = {...feature, properties:{...feature.properties,verified:false,fidelity:'mapped-track-candidate'}};
  const checked = {...feature, properties:{...feature.properties,routeIds:[route.id],verifiedStops:['焦作','郑州','郑州东']}};
  const shortened = {...route,to:'郑州',stops:['焦作','郑州']};
  const model = routeGeometry(shortened,{stations,corridors:{features:[candidate,checked]}});
  assert.equal(model.status,'mapped');
});
