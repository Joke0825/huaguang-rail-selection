import test from 'node:test';
import assert from 'node:assert/strict';
import {createRouter} from '../cloudflare/worker.mjs';

const seen=[];
const fakeStore={version:async mode=>({id:mode+'-version'}),saveAndPublish:async(mode,body)=>{seen.push([mode,body]);return {version:{id:'next'}};},public:async mode=>({routes:[{id:mode}]}),admin:async mode=>({version:{id:mode}}),saveDraft:async(mode,body)=>{seen.push([mode,body]);return {revision:'next'};}};
const router=createRouter({store:()=>fakeStore,auth:async()=>null,session:async()=>({role:'admin',sessionId:'session'}),sameOrigin:req=>{if(req.headers.get('Origin')!=='https://example.com')throw Object.assign(new Error('cross-site'),{status:403});},importer:async()=>null});
const env={DB:{},ASSETS:{fetch:async()=>new Response('asset')}};
test('HTTP and www open the HTTPS root domain while workers.dev remains available',async()=>{
  const site={...env,PUBLIC_ORIGIN:'https://rail.example.com',WORKERS_ORIGIN:'https://rail.example.workers.dev'};
  for (const host of ['http://rail.example.com','http://www.rail.example.com','https://www.rail.example.com']) {
    for (const path of ['/?q=G1','/api/conventional/data','//untrusted.example/test']) {
      const r=await router.fetch(new Request(host+path),site);
      assert.equal(r.status,308);
      assert.equal(r.headers.get('Location'),site.PUBLIC_ORIGIN+path);
    }
  }
  for (const host of [site.PUBLIC_ORIGIN,site.WORKERS_ORIGIN]) {
    const r=await router.fetch(new Request(host+'/'),site);
    assert.equal(r.status,200);
    assert.equal(await r.text(),'asset');
  }
  const post=await createRouter().fetch(new Request('http://rail.example.com/api/login',{method:'POST'}),site);
  assert.equal(post.status,403);
  assert.equal(post.headers.get('Location'),null);
});

test('public catalog returns the requested rail mode without exposing source files',async()=>{
  let response=await router.fetch(new Request('https://example.com/api/conventional/data'),env);
  assert.equal(response.status,200); assert.equal((await response.json()).routes[0].id,'conventional');
  response=await router.fetch(new Request('https://example.com/server.py'),env);assert.equal(response.status,404);
  response=await router.fetch(new Request('https://example.com/api/missing'),env);assert.equal(response.status,404);
  response=await router.fetch(new Request('https://example.com/index.html'),env);assert.equal(await response.text(),'asset');
});
test('draft writes require same origin and forward mode and body',async()=>{
  const options={method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.example'},body:JSON.stringify({draft:{}})};
  let response=await router.fetch(new Request('https://example.com/api/admin/draft',options),env);
  assert.equal(response.status,403);
  options.headers.Origin='https://example.com';
  response=await router.fetch(new Request('https://example.com/api/conventional/admin/draft',options),env);
  assert.equal(response.status,200);assert.equal(seen.at(-1)[0],'conventional');assert.deepEqual(seen.at(-1)[1],{draft:{}});
});

test('version endpoint stays small and commit is authenticated and mode-aware',async()=>{
  const ver=await router.fetch(new Request('https://example.com/api/conventional/version'),env);
  assert.deepEqual(await ver.json(),{id:'conventional-version'});
  assert.equal(ver.headers.get('cache-control'),'no-store');
  const options={method:'POST',headers:{'Content-Type':'application/json',Origin:'https://example.com'},body:JSON.stringify({baseVersion:'v1',revision:null,draft:{}})};
  const result=await router.fetch(new Request('https://example.com/api/conventional/admin/commit',options),env);
  assert.equal(result.status,200); assert.equal(seen.at(-1)[0],'conventional');
});
