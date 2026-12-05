import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {NETWORK_CORRIDORS, RAIL_BUREAUS, BUREAU_SEGMENTS, buildNetworkLayers} from '../network-layers.mjs';
const admin=JSON.parse(readFileSync(new URL('../data/administrative.json',import.meta.url),'utf8'));
const geo=JSON.parse(readFileSync(new URL('../data/geo.json',import.meta.url),'utf8'));

test('2016 plan has the requested distinct eight vertical and eight horizontal corridors',()=>{
  const vertical=['沿海通道','京沪通道','京港（台）通道','京哈—京港澳通道','呼南通道','京昆通道','包（银）海通道','兰（西）广通道'];
  const horizontal=['绥满通道','京兰通道','青银通道','陆桥通道','沿江通道','沪昆通道','厦渝通道','广昆通道'];
  assert.deepEqual(NETWORK_CORRIDORS.filter(x=>x.axis==='纵').map(x=>x.name),vertical);
  assert.deepEqual(NETWORK_CORRIDORS.filter(x=>x.axis==='横').map(x=>x.name),horizontal);
  assert.equal(new Set(NETWORK_CORRIDORS.map(x=>x.id)).size,16);
  assert.ok(NETWORK_CORRIDORS.find(x=>x.id==='beijing-hongkong-taipei').paths.some(path=>path.includes('台北')));
  assert.ok(NETWORK_CORRIDORS.find(x=>x.id==='yangtze').paths.some(path=>path.includes('安庆')));
});

test('map layers contain all 16 corridor switches, 18 headquarters, and source-backed partial segments',()=>{
  const result=buildNetworkLayers(admin,geo);
  assert.equal(new Set(result.corridors.map(x=>x.corridorId)).size,16);
  assert.equal(result.bureaus.filter(x=>x.kind==='总部城市标注').length,18);
  assert.equal(new Set(result.bureaus.map(x=>x.bureauId)).size,18);
  assert.ok(result.bureaus.filter(x=>x.kind==='局属线路示意').length>0);
  assert.ok(result.bureaus.every(x=>x.source && x.labelPoint?.length===2));
  assert.ok(result.corridors.every(x=>x.coordinates.length>=2 && x.source && x.visible));
  assert.ok(result.corridors.every(x=>x.coordinates.every(p=>p.length===2 && p.every(Number.isFinite))));
  for(const c of NETWORK_CORRIDORS) assert.equal(result.corridors.filter(x=>x.corridorId===c.id && x.showLabel).length,1);
  assert.match(result.notes.corridors,/规划通道示意/);
  assert.match(result.notes.bureaus,/非精确边界/);
  assert.deepEqual(result.missing,['大花岭','虞城']);
});

test('a missing intermediate anchor splits paths instead of inventing a bridge',()=>{
  const features=[['北京',[116,40]],['济南',[117,36]],['蚌埠',[117.4,33]],['南京',[118,32]],['上海',[121,31]]]
    .map(([name,labelCenter])=>({properties:{name,labelCenter}}));
  const result=buildNetworkLayers({cities:{features}},{});
  assert.ok(result.missing.includes('天津'));
  const segments=result.corridors.filter(x=>x.corridorId==='beijing-shanghai');
  assert.ok(segments.some(x=>x.nodeNames.join(',')==='济南,蚌埠,南京,上海'));
  assert.ok(!segments.some(x=>x.nodeNames.join(',').includes('北京,济南')));
});

test('bureau layer uses sourced line examples rather than province-shaped claims',()=>{
  assert.equal(RAIL_BUREAUS.length,18);
  assert.equal(new Set(RAIL_BUREAUS.map(x=>x.id)).size,18);
  assert.ok(BUREAU_SEGMENTS.every(x=>RAIL_BUREAUS.some(b=>b.id===x.bureau) && x.source.startsWith('https://') && x.asOf));
  const result=buildNetworkLayers(admin,geo);
  for (const item of result.bureaus) {
    assert.ok(['总部城市标注','局属线路示意'].includes(item.kind));
    assert.equal(item.coordinates.length===0,item.kind==='总部城市标注');
    if (item.coordinates.length) assert.ok(item.nodeNames.length>=2);
  }
});
