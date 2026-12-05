import test from 'node:test';
import assert from 'node:assert/strict';
import {buildRegionCityChoices,searchRegionCities} from '../admin.js';
const feature=(province,name,fullname,code)=>({properties:{province,name,fullname,code,labelCenter:[110,30]},geometry:{type:'Polygon',coordinates:[[[110,30],[111,30],[111,31],[110,30]]]}});

test('city and station search selects actual matching administrative geometry',()=>{
  const features=[feature('河南','郑州','郑州市','410100'),feature('山西','太原','太原市','140100')];
  const stations={'郑州东':{province:'河南省',city:'郑州市'},'太原南':{province:'山西省',city:'太原市'},'待核站':{}};
  const choices=buildRegionCityChoices(features,stations,[{stops:['郑州东','未知站']}]);
  assert.equal(searchRegionCities(choices,'郑州东')[0].id,'410100');
  assert.equal(searchRegionCities(choices,'太原')[0].id,'140100');
  assert.deepEqual(searchRegionCities(choices,'郑州')[0].geometry,features[0].geometry);
  assert.equal(searchRegionCities(choices,'待核站')[0].missing,true);
  assert.equal(searchRegionCities(choices,'未知站')[0].missing,true);
  assert.equal(searchRegionCities(choices,'').filter(x=>x.missing).length,0);
});

test('same-named areas require unambiguous province and full name',()=>{
  const features=[feature('台湾','嘉义','嘉义市','a'),feature('台湾','嘉义','嘉义县','b'),feature('河南','同名','同名市','c'),feature('山西','同名','同名市','d')];
  const choices=buildRegionCityChoices(features,{'甲站':{province:'台湾',city:'嘉义市'},'乙站':{province:'台湾',city:'嘉义'},'丙站':{province:'山西',city:'同名市'}});
  assert.equal(searchRegionCities(choices,'甲站')[0].id,'a');
  assert.equal(searchRegionCities(choices,'乙站')[0].missing,true);
  assert.equal(searchRegionCities(choices,'丙站')[0].id,'d');
});
