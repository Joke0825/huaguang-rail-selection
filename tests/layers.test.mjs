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
  assert.equal((svg.match(/data-route-station=/g)??[]).length,3);
  assert.doesNotMatch(svg,/<rect\b|测试站|G1|G2/);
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
  assert.doesNotMatch(svg,/>嘉义<\/text>/);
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
  assert.doesNotMatch(svg,/>郑州<\/text>/);
  assert.doesNotMatch(svg,/>开封<\/text>/);
  assert.doesNotMatch(svg,/>洛阳<\/text>/);
});


test('city level only shows cities touched by selected routes, including matching province', async () => {
  const {RailMap}=await import('../map.js');
  const labels=Array.from({length:3},(_,index)=>({point:[100+index,120+index],name:`城市${index}`,key:`${index}`,label:{attrs:{display:'none'},style:{},setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]}}}));
  const layer={attrs:{},setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]}};
  const map={view:{scale:.5},size:{w:600,h:500},boundaryLevel:'city',cityLabels:labels,routeCities:new Set(),
    root:{setAttribute(){}},groups:{cities:{removeAttribute(){},setAttribute(){}},labels:{children:[]},regionLabels:{children:[]},cityLabels:layer},screen:p=>p};
  RailMap.prototype.scalePlaceLabels.call(map);
  assert.equal(layer.attrs.display,undefined);
  assert.equal(labels.filter(x=>x.label.attrs.display==='none').length,3);
  map.routeCities=new Set(['1']); RailMap.prototype.scalePlaceLabels.call(map);
  assert.deepEqual(labels.map(x=>x.label.attrs.display),['none',undefined,'none']);
  map.routeCities=new Set(['2']); RailMap.prototype.scalePlaceLabels.call(map);
  assert.deepEqual(labels.map(x=>x.label.attrs.display),['none','none',undefined]);
  map.boundaryLevel='province'; RailMap.prototype.scalePlaceLabels.call(map);
  assert.equal(layer.attrs.display,'none');
});

test('route city matching uses province and unambiguous city names, including aliases', async()=>{
  const {routeCityIds}=await import('../map.js');
  const feature=(province,name,fullname)=>({properties:{province,name,fullname,labelCenter:[113,35]}});
  const geo={cities:{features:[feature('河南','同名','同名市'),feature('河北','同名','同名市'),feature('河南','别名','别名市')]},
    stations:{甲:{province:'河南省',city:'同名市',cityAliases:['别名市']},乙:{province:'河北',city:'同名市',cityAliases:{invalid:true}}}};
  const id=(province,name)=>JSON.stringify([province,name]);
  assert.deepEqual([...routeCityIds(geo,[{stops:['甲']}])].sort(),[id('河南','同名市'),id('河南','别名市')].sort());
  assert.deepEqual([...routeCityIds(geo,[{stops:['乙']}])],[id('河北','同名市')]);
  assert.equal(routeCityIds(geo,[]).size,0);
});

test('map export picks endpoints and major intermediate stations without label leader lines',async()=>{
  const {buildMapArtwork}=await import('../map.js');
  const stations=Object.fromEntries(Array.from({length:12},(_,i)=>[`站${i}`,{lon:100+i*1.4,lat:30+i*.35,province:'河南',city:i===6?'郑州':'普通'}]));
  const route={id:'long',from:'站0',to:'站11',stops:Object.keys(stations)};
  const geo={stations,provinces:{features:[{properties:{name:'河南'},geometry:{type:'Polygon',coordinates:[[[95,25],[125,25],[125,42],[95,25]]]}}]}};
  const svg=buildMapArtwork(geo,[route],new Map(),()=> '#286e71');
  assert.match(svg,/data-station-label="站0"/);
  assert.match(svg,/data-station-label="站11"/);
  assert.match(svg,/data-station-label="站6"/);
  assert.ok((svg.match(/data-station-label=/g)??[]).length<route.stops.length);
  assert.equal((svg.match(/data-map-station=/g)??[]).length,route.stops.length);
  assert.doesNotMatch(svg,/<line\b/);
});

test('map export includes only visible custom areas with their current colors',async()=>{
  const {buildMapArtwork}=await import('../map.js');
  const geometry={type:'Polygon',coordinates:[[[110,30],[118,30],[118,40],[110,30]]]};
  const geo={provinces:{features:[{properties:{name:'河南'},geometry}]},regions:[
    {id:'shown',name:'显示区',color:'#ac1432',geometry}, {id:'hidden',name:'隐藏区',color:'#128765',geometry}]};
  const svg=buildMapArtwork(geo,[],new Map(),()=> '#286e71',{},'#374c42',[],{},new Set(['shown']));
  assert.match(svg,/data-region="shown"[^>]*fill="#ac1432"/);
  assert.doesNotMatch(svg,/data-region="hidden"/);
});

test('custom area labels do not cover the station at their center',async()=>{
  const {buildMapArtwork}=await import('../map.js');
  const geometry={type:'Polygon',coordinates:[[[110,30],[118,30],[118,40],[110,30]]]};
  const geo={provinces:{features:[{properties:{name:'河南'},geometry}]},
    stations:{郑州东:{lon:113.6,lat:34.7,province:'河南',city:'郑州'}},
    regions:[{id:'r',name:'测试区域',color:'#ac1432',labelCenter:[113.6,34.7],geometry}]};
  const route={id:'g',from:'郑州东',to:'郑州东',stops:['郑州东']};
  const svg=buildMapArtwork(geo,[route],new Map(),()=> '#286e71',{},'#374c42',[],{},new Set(['r']));
  const station=svg.match(/data-station-label="郑州东" x="([^"]+)" y="([^"]+)"/);
  const region=svg.match(/<text x="([^"]+)" y="([^"]+)"[^>]*>测试区域<\/text>/);
  assert.ok(station);
  if (region) assert.notDeepEqual(region.slice(1),station.slice(1));
});

test('circle color is retained for the screen and used by exported artwork',async()=>{
  const {RailMap,buildMapArtwork}=await import('../map.js');
  const map={paintRadiation(){}};
  RailMap.prototype.setCityRadiationCircles.call(map,[{center:'郑州',visible:true,radiusKm:100,color:'#b70f20'}]);
  assert.equal(map.cityRadiationCircles[0].color,'#b70f20');
  const geo={provinces:{features:[{properties:{name:'河南'},geometry:{type:'Polygon',coordinates:[[[110,30],[118,30],[118,40],[110,30]]]}}]},cities:{features:[{properties:{name:'郑州',province:'河南',labelCenter:[113.6,34.7]},geometry:null}]}};
  const svg=buildMapArtwork(geo,[],new Map(),()=> '#286e71',{},'#374c42',map.cityRadiationCircles);
  assert.match(svg,/data-city-radiation-circle=""[^>]+fill="#b70f20"/i);
  assert.match(svg,/data-city-radiation-circle=""[^>]+stroke="#b70f20"/i);
  assert.match(buildMapArtwork(geo,[],new Map(),()=> '#286e71',{},'#374c42',[{center:'郑州',visible:true,color:'invalid'}]), /data-city-radiation-circle=""[^>]+fill="#3b78a2"/);
});

test('map artwork includes names of route stations and preserves important endpoints', async()=>{
  const {buildMapArtwork}=await import('../map.js');
  const geo={stations:source,provinces:{features:[{properties:{name:'河南'},geometry:{type:'Polygon',coordinates:[[[110,30],[118,30],[118,40],[110,30]]]}}]},cities:{features:[]}};
  const svg=buildMapArtwork(geo,[routeA],new Map([[routeA.id,{segments:[pieceA,pieceB]}]]),()=> '#286e71');
  for (const name of routeA.stops) assert.match(svg,new RegExp(`data-station-label="[^"]*"[^>]*>${name}</text>`));
  assert.match(svg,/© OpenStreetMap contributors/);
  assert.doesNotMatch(svg,/<rect\b/);
});

test('network reference layers stay independent, respect visibility, and appear below chosen tracks in map artwork',async()=>{
  const {RailMap,buildMapArtwork}=await import('../map.js');
  const map={paintNetwork(){this.painted=true}};
  const layers={corridors:[{id:'main',name:'京广走廊',color:'#456789',coordinates:[[113.77,34.76],[112.61,37.78]],labelPoint:[113,36],visible:true}],
    bureaus:[{id:'hide',name:'隐藏线路',color:'#ab1234',coordinates:[[113,34],[114,35]],visible:false}]};
  RailMap.prototype.setNetworkLayers.call(map,layers);
  assert.equal(map.painted,true);
  assert.equal(map.networkLayers.corridors[0].name,'京广走廊');
  const geo={stations:source,provinces:{features:[{properties:{name:'河南'},geometry:{type:'Polygon',coordinates:[[[110,30],[118,30],[118,40],[110,30]]]}}]},cities:{features:[]}};
  const svg=buildMapArtwork(geo,[routeA],new Map([[routeA.id,{segments:[pieceA,pieceB]}]]),()=> '#286e71',{},'#374c42',[],map.networkLayers);
  assert.match(svg,/data-network-line="main"[^>]*stroke="#456789"/);
  assert.match(svg,/>京广走廊<\/text>/);
  assert.doesNotMatch(svg,/隐藏线路/);
  assert.ok(svg.indexOf('data-network-line="main"') < svg.indexOf('stroke="#286e71"'));
});

test('reference layers allow point-only bureau labels and suppress repeated branch labels',async()=>{
  const {RailMap,buildMapArtwork}=await import('../map.js');
  const map={paintNetwork(){}};
  RailMap.prototype.setNetworkLayers.call(map,{corridors:[{id:'branch',name:'京广走廊',coordinates:[[113,34],[114,35]],showLabel:false,labelPoint:[113,34]}],bureaus:[{id:'headquarters',name:'郑州局',coordinates:[],labelPoint:[113.6,34.7],color:'#123456'}]});
  assert.equal(map.networkLayers.bureaus.length,1);
  const geo={provinces:{features:[{properties:{name:'河南'},geometry:{type:'Polygon',coordinates:[[[110,30],[118,30],[118,40],[110,30]]]}}]}};
  const svg=buildMapArtwork(geo,[],new Map(),()=> '#286e71',{},'#374c42',[],map.networkLayers);
  assert.match(svg,/data-network-label="headquarters"[^>]*>郑州局<\/text>/);
  assert.doesNotMatch(svg,/data-network-label="branch"/);
  assert.doesNotMatch(svg,/data-network-line="headquarters"/);
});

test('city and province sharing a name are distinct, except municipality labels supplied by province layer',async()=>{
  const {showCityLabel}=await import('../map.js');
  assert.equal(showCityLabel('吉林','吉林'),true);
  assert.equal(showCityLabel('香港','香港'),true);
  assert.equal(showCityLabel('澳门','澳门'),true);
  assert.equal(showCityLabel('北京','北京'),false);
  assert.equal(showCityLabel('上海','上海'),false);
});

test('shared interchange stations receive prominent labels on map export',async()=>{
  const {buildMapArtwork}=await import('../map.js');
  const common={...routeB,stops:['太原南','郑州航空港','郑州东']};
  const geo={stations:source,provinces:{features:[{properties:{name:'河南'},geometry:{type:'Polygon',coordinates:[[[110,30],[118,30],[118,40],[110,30]]]}}]}};
  const svg=buildMapArtwork(geo,[routeA,common],new Map([[routeA.id,{segments:[pieceA,pieceB]}],[common.id,{segments:[]}]]),()=> '#286e71');
  assert.match(svg,/data-station-label="郑州航空港"[^>]*font-size="13"[^>]*font-weight="700"/);
  assert.equal((svg.match(/data-station-label="郑州航空港"/g)??[]).length,1);
});
