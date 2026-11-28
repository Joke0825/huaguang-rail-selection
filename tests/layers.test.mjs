import test from 'node:test';
import assert from 'node:assert/strict';
import { groupRouteAreas, matchesRouteArea } from '../core.mjs';
import { buildRouteOverlay } from '../map.js';

const source = {
  '太原南': {lon:112.61,lat:37.78,province:'山西省',city:'太原市'},
  '郑州东': {lon:113.77,lat:34.76,province:'河南',city:'郑州'},
  '郑州航空港': {lon:113.88,lat:34.49,province:'河南省',city:'郑州市'},
};
const routeA = {id:'route1',code:'G1',from:'郑州东',to:'太原南',stops:['郑州东','郑州航空港','太原南']};
const routeB = {id:'route2',code:'G2',from:'太原南',to:'郑州东',stops:['太原南','郑州东']};
const clipped = {id:'conflict',code:'TEST',stops:['测试站']};
const coordinate = (name) => [source[name].lon,source[name].lat];
const pieceA = {from:'郑州东',to:'郑州航空港',kind:'verified',coordinates:[coordinate('郑州东'),coordinate('郑州航空港')]};
const pieceB = {from:'郑州航空港',to:'太原南',kind:'schematic',coordinates:[coordinate('郑州航空港'),coordinate('太原南')]};

test('province and city filters match the same actual stop and merge administrative suffixes', () => {
  const areas = groupRouteAreas([routeA],source);
  assert.equal(areas.get('河南').size,1);
  assert.ok(areas.get('河南').has('郑州'));
  assert.equal(matchesRouteArea(areas,'山西','郑州'),false);
  assert.equal(matchesRouteArea(areas,'','郑州'),true);
  assert.equal(matchesRouteArea(areas,'河南',''),true);
  assert.equal(matchesRouteArea(areas,'北京',''),false);
});

test('transparent overlay artwork contains selected lines and one label per drawable station', () => {
  const models = new Map([
    [routeA.id,{segments:[pieceA,pieceB]}],
    [routeB.id,{segments:[{...pieceA,from:pieceA.to,to:pieceA.from,coordinates:[...pieceA.coordinates].reverse()}]}],
    [clipped.id,{segments:[]}],
  ]);
  const svg = buildRouteOverlay([routeA,routeB,clipped],models,source,()=>'#286e71','#374c42');
  assert.match(svg,/© OpenStreetMap contributors/);
  assert.equal((svg.match(/<path\b/g)??[]).length,2);
  assert.equal((svg.match(/<text\b/g)??[]).length,4); // Three station labels and attribution.
  assert.match(svg,/width="3840" height="2160"/);
  assert.match(svg,/郑州航空港/);
  assert.doesNotMatch(svg,/<rect\b|<circle\b|测试站|G1|G2/);
});

test('empty selections do not create a misleading PNG artwork', () => {
  assert.equal(buildRouteOverlay([clipped],new Map(),source,()=>'#286e71'),'');
});

test('secondary administrative areas can be filtered without double-counting the primary city', () => {
  const mapped = {...source,'郑州东':{...source['郑州东'],cityAliases:['中原新区']}};
  const counted = groupRouteAreas([routeA],mapped);
  const searched = groupRouteAreas([routeA],mapped,{includeAliases:true});
  assert.equal(matchesRouteArea(searched,'河南','中原新区'),true);
  assert.equal(matchesRouteArea(counted,'河南','中原新区'),false);
});

test('city radiation is independent of routes, resolves city suffixes and points outward', async () => {
  const {radiationPairs} = await import('../map.js');
  const geo={cities:{features:[
    {properties:{name:'郑州',fullname:'郑州市',labelCenter:[113.6,34.7]}},
    {properties:{name:'洛阳',fullname:'洛阳市',labelCenter:[112.4,34.6]}},
  ]}};
  assert.deepEqual(radiationPairs(geo,{center:'郑州市',targets:['洛阳','洛阳','郑州','未知'],visible:true}),
    [{from:[113.6,34.7],to:[112.4,34.6],name:'洛阳'}]);
  assert.deepEqual(radiationPairs(geo,{center:'郑州',targets:['洛阳'],visible:false}),[]);
});

test('map PNG artwork includes geography, selected lines and optional radiation on a transparent canvas', async () => {
  const {buildMapArtwork} = await import('../map.js');
  const geo={stations:source,provinces:{features:[{properties:{name:'河南'},geometry:{type:'Polygon',coordinates:[[[110,33],[115,33],[115,36],[110,33]]]}}]},
    cities:{features:[{properties:{name:'郑州',provinceName:'河南',labelCenter:[113.6,34.7]},geometry:null},
      {properties:{name:'太原',provinceName:'山西',labelCenter:[112.6,37.8]},geometry:null}]}};
  const models=new Map([[routeA.id,{segments:[pieceA,pieceB]}]]);
  const hidden=buildMapArtwork(geo,[routeA],models,()=>'#286e71',{center:'郑州',targets:['太原'],visible:false});
  assert.match(hidden,/© OpenStreetMap contributors/);
  assert.match(hidden,/width="3840" height="2160"/);
  assert.match(hidden,/河南/);
  assert.match(hidden,/郑州/);
  assert.match(hidden,/#286e71/);
  assert.doesNotMatch(hidden,/<rect\b|<polygon\b/);
  const shown=buildMapArtwork(geo,[routeA],models,()=>'#286e71',{center:'郑州',targets:['太原'],visible:true});
  assert.match(shown,/<polygon\b/);
  assert.match(shown,/<path data-city-radiation-arrow="" d="M[^"]+ Q/);
});

test('qualified city names disambiguate province and full administrative names without guessing', async () => {
  const {radiationPairs,buildMapArtwork}=await import('../map.js');
  const feature=(province,name,fullname,point)=>({properties:{province,name,fullname,labelCenter:point},geometry:null});
  const geo={provinces:{features:[{properties:{name:'台湾'},geometry:{type:'Polygon',coordinates:[[[110,20],[125,20],[125,40],[110,20]]]}}]},cities:{features:[
    feature('河南','郑州','郑州市',[113.6,34.7]),
    feature('台湾','嘉义','嘉义市',[120.45,23.48]),
    feature('台湾','嘉义','嘉义县',[120.25,23.46]),
    feature('甲省','同名','同名市',[111,30]),
    feature('乙省','同名','同名市',[115,30]),
  ]}};
  const chosen=radiationPairs(geo,{center:'河南省/郑州市',targets:['台湾/嘉义县','台湾/嘉义市','乙省/同名市','不存在/同名市','同名','台湾/嘉义'],visible:true});
  assert.deepEqual(chosen.map((p)=>p.to),[[120.25,23.46],[120.45,23.48],[115,30]]);
  assert.deepEqual(radiationPairs(geo,{center:'同名',targets:['郑州'],visible:true}),[]);
  assert.deepEqual(radiationPairs(geo,{center:'河南/郑州',targets:['河南省/郑州市'],visible:true}),[]);
  const svg=buildMapArtwork(geo,[],new Map(),()=>'#286e71',{center:'河南/郑州',targets:['台湾/嘉义县'],visible:true});
  assert.match(svg,/>嘉义<\/text>/);
  assert.equal((svg.match(/>嘉义<\/text>/g)??[]).length,1);
});

test('export label placement keeps nearby cities and provinces legible without overlapping', async () => {
  const {layoutMapLabels}=await import('../map.js');
  const input=[
    {name:'重庆',kind:'city',point:[1000,500]},
    {name:'铜仁',kind:'city',point:[1003,502]},
    {name:'怀化',kind:'city',point:[1006,505]},
    {name:'邵阳',kind:'city',point:[1008,507]},
    {name:'湖南',kind:'province',point:[1005,504]},
  ];
  const placed=layoutMapLabels(input);
  assert.equal(placed.length,input.length);
  assert.ok(placed.some((label)=>label.kind==='city' && label.displaced));
  for (let i=0;i<placed.length;i++) for (let j=i+1;j<placed.length;j++) {
    const a=placed[i].box,b=placed[j].box;
    assert.ok(!(a[0]<b[2] && a[2]>b[0] && a[1]<b[3] && a[3]>b[1]),`${placed[i].name} overlaps ${placed[j].name}`);
  }
});

test('city circle and curved arrows export independently, with adjustable geographic radius', async () => {
  const {buildMapArtwork}=await import('../map.js');
  const city=(name,center)=>({properties:{name,fullname:`${name}市`,province:'河南',labelCenter:center},geometry:null});
  const geo={stations:source,provinces:{features:[{properties:{name:'河南'},geometry:{type:'Polygon',coordinates:[[[110,30],[118,30],[118,40],[110,30]]]}}]},
    cities:{features:[city('郑州',[113.6,34.7]),city('洛阳',[112.4,34.6])]}};
  const artwork=(arrow,circle)=>buildMapArtwork(geo,[],new Map(),()=>'#286e71',arrow,'#374c42',circle);
  const off=artwork({center:'郑州',targets:['洛阳'],visible:false},{center:'郑州',visible:false});
  assert.doesNotMatch(off,/data-city-radiation-(?:arrow|circle)/);
  const onlyCircle=artwork({center:'郑州',targets:['洛阳'],visible:false},{center:'郑州',visible:true,radiusKm:250});
  assert.match(onlyCircle,/data-city-radiation-circle/);
  assert.doesNotMatch(onlyCircle,/data-city-radiation-arrow/);
  const radius=Number(onlyCircle.match(/data-city-radiation-circle=""[^>]* r="([\d.]+)"/)[1]);
  const big=artwork({center:'郑州',targets:['洛阳'],visible:true},{center:'郑州',visible:true,radiusKm:500});
  assert.match(big,/data-city-radiation-arrow="" d="M[^\"]+ Q/);
  assert.ok(Number(big.match(/data-city-radiation-circle=""[^>]* r="([\d.]+)"/)[1])>radius*1.8);
  const onlyArrow=artwork({center:'郑州',targets:['洛阳'],visible:true},{center:'郑州',visible:false});
  assert.match(onlyArrow,/data-city-radiation-arrow/);
  assert.doesNotMatch(onlyArrow,/data-city-radiation-circle/);
});

test('multiple independent city circles retain visibility and radius in the map export', async () => {
  const {buildMapArtwork}=await import('../map.js');
  const geo={provinces:{features:[{properties:{name:'河南'},geometry:{type:'Polygon',coordinates:[[[110,30],[118,30],[118,40],[110,30]]]}}]},
    cities:{features:[{properties:{name:'郑州',province:'河南',labelCenter:[113.6,34.7]},geometry:null},
      {properties:{name:'洛阳',province:'河南',labelCenter:[112.4,34.6]},geometry:null},
      {properties:{name:'开封',province:'河南',labelCenter:[114.3,34.8]},geometry:null}]}};
  const circles=[{center:'郑州',visible:true,radiusKm:100},{center:'洛阳',visible:false,radiusKm:300},{center:'开封',visible:true,radiusKm:500}];
  const svg=buildMapArtwork(geo,[],new Map(),()=>'#286e71',{},'#374c42',circles);
  const rendered=[...svg.matchAll(/data-city-radiation-circle=""[^>]* r="([\d.]+)"/g)].map((m)=>Number(m[1]));
  assert.equal(rendered.length,2);
  assert.ok(rendered[1]>rendered[0]*4);
  assert.match(svg,/>郑州<\/text>/);
  assert.match(svg,/>开封<\/text>/);
  assert.doesNotMatch(svg,/>洛阳<\/text>/);
});
