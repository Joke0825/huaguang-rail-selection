import test from 'node:test';
import assert from 'node:assert/strict';
import { arrivalLabel, mergeGeography, restoreSelection, restoreCustomRegions } from '../modes.mjs';

test('custom regions migrate the old switch and preserve per-mode choices and colors', () => {
  const regions=[{id:'one',color:'#112233',defaultVisible:true},{id:'two',color:'#445566',defaultVisible:false}];
  const hidden=restoreCustomRegions(regions,{},false);
  assert.deepEqual([...hidden.ids],[]);
  const shown=restoreCustomRegions(regions,{},true);
  assert.deepEqual([...shown.ids],['one','two']);
  const mode=restoreCustomRegions(regions,{customRegionIds:['two','deleted'],customRegionColors:{two:'#abcdef',one:'red',deleted:'#123456'}},true);
  assert.deepEqual([...mode.ids],['two']);
  assert.deepEqual(mode.colors,{two:'#abcdef'});
  assert.equal(mode.regions[1].color,'#abcdef');
  assert.equal(mode.defaults.two,'#445566');
  assert.equal(regions[1].color,'#445566');
  assert.deepEqual([...restoreCustomRegions(regions,{},undefined).ids],['one']);
});

test('arrival labels distinguish same day, next day and later arrivals', () => {
  assert.equal(arrivalLabel(0), '');
  assert.equal(arrivalLabel(1), '次日 ');
  assert.equal(arrivalLabel(2), '第 3 天 ');
});

test('conventional geography keeps the base map and uses only conventional track candidates', () => {
  const base = { stations: { A: { city:'A' } }, provinces: {features:[1]}, corridors: {type:'FeatureCollection',features:[1]}, appearance:{routeColors:{G1:'#abcdef'}} };
  const added = { stations: { B: { city:'B' } }, corridors: {type:'FeatureCollection',features:[2]} };
  const result = mergeGeography(base, added);
  assert.deepEqual(Object.keys(result.stations), ['B']);
  assert.deepEqual(result.corridors.features, [2]);
  assert.equal(result.provinces,base.provinces);
  assert.equal(result.appearance,undefined);
});

test('each mode restores its own selected routes and removes missing IDs', () => {
  const routes = [{id:'G1'},{id:'G2'}];
  assert.deepEqual(restoreSelection({selected:['G2','removed'],focus:'G2'},routes), {selected:['G2'],focus:'G2'});
  assert.deepEqual(restoreSelection({selected:['removed'],focus:'removed'},routes), {selected:[],focus:null});
});

test('searchable city and resource choices match partial full-width and case-insensitive input', async () => {
  const {filterChoices} = await import('../modes.mjs');
  const choices = [{label:'河南 · 郑州市',value:'河南/郑州市'},{label:'上海 · 上海市',value:'上海/上海市'}, {label:'G3401 · 郑州',value:'g3401'}];
  assert.deepEqual(filterChoices(choices,'郑州').map((entry)=>entry.value), ['河南/郑州市','g3401']);
  assert.deepEqual(filterChoices(choices,'ｇ３４０１').map((entry)=>entry.value), ['g3401']);
  assert.equal(filterChoices(choices,'不存在').length,0);
});
