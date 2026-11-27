import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {mergeGeography} from '../modes.mjs';

const source=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const start=source.indexOf('function mayFallbackToBundled(');
const end=source.indexOf('\nlet areaData;',start);
assert.ok(start>=0 && end>start,'catalog loading functions must exist');
const loadCatalog=vm.runInNewContext(source.slice(start,end)+'\nloadCatalog',{mergeGeography});

function scenario(apiError) {
  const calls=[];
  const request=async (url)=>{
    calls.push(url);
    if (url.includes('/api/')) throw apiError;
    if (url.endsWith('routes.json')) return {routes:[{id:'bundled'}]};
    if (url.endsWith('conventional.json')) return {routes:[{id:'conventional'}]};
    if (url.endsWith('geo.json')) return {stations:{}};
    throw new Error(url);
  };
  return {request,calls};
}

test('public HTTPS does not silently substitute bundled data for API outage or 404', async () => {
  for (const error of [new Error('offline'),Object.assign(new Error('404'),{status:404}),Object.assign(new Error('500'),{status:500})]) {
    const {request,calls}=scenario(error);
    await assert.rejects(loadCatalog(request,'high',{protocol:'https:',hostname:'rail.example.com'}), e=>e===error);
    assert.equal(calls.length,1);
  }
});

test('local and static previews retain bundled fallback while other HTTP errors still surface', async () => {
  for (const location of [{protocol:'http:',hostname:'127.0.0.1'},{protocol:'file:',hostname:''},{protocol:'https:',hostname:'localhost'}]) {
    const {request,calls}=scenario(Object.assign(new Error('404'),{status:404}));
    const result=await loadCatalog(request,'conventional',location);
    assert.equal(result.staticMode,true);
    assert.equal(result.data.routes[0].id,'conventional');
    assert.ok(calls.includes('./data/conventional.json'));
  }
  const error=Object.assign(new Error('500'),{status:500});
  const {request,calls}=scenario(error);
  await assert.rejects(loadCatalog(request,'high',{protocol:'http:',hostname:'localhost'}),e=>e===error);
  assert.equal(calls.length,1);
});

test('a failed public reload clears the previously displayed data and map', async () => {
  const begin=source.indexOf('async function load(reload=false)');
  const finish=source.indexOf('\nfunction populateGroups()',begin);
  assert.ok(begin>=0 && finish>begin);
  const elements=new Map();
  const element=(id)=>{
    if (!elements.has(id)) elements.set(id,{textContent:'',replaceChildren(...values){this.children=values;}});
    return elements.get(id);
  };
  const state={mode:'high',models:new Map(),selected:new Set(['stale']),focus:'stale',areas:new Map(),allAreas:new Map(),data:{routes:[{id:'stale'}],geo:{stations:{}}}};
  const mapCalls=[];
  const map=Object.fromEntries(['setSelection','setGeography','setRegions','setCityRadiation','setCityRadiationCircles'].map((name)=>[name,(...args)=>mapCalls.push([name,...args])]));
  const context={state,map,loadCatalog,request:async ()=>{throw new Error('offline')},window:{location:{protocol:'https:',hostname:'rail.example.com'}},
    document:{querySelectorAll:()=>[]},$:element,make:(_tag,_cls,text)=>text,stopAnimation:()=>{},routeColor:()=>'',draw:()=>{},notify:()=>{},
    Map,Set};
  const load=vm.runInNewContext('let loadingSerial=0;\n'+source.slice(begin,finish)+'\nload',context);
  assert.equal(await load(true),null);
  assert.equal(state.data,null);
  assert.equal(state.selected.size,0);
  assert.equal(element('map-quality').textContent,'数据读取失败');
  assert.equal(element('route-list').children[0],'车次数据加载失败，请重新载入页面。');
  assert.ok(mapCalls.some(([name,geo])=>name==='setGeography' && Object.keys(geo.stations).length===0));
});
