import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { zipSync, strToU8 } from 'fflate';
import { parseWorkbook, handleImport } from './import.mjs';
import { createCatalogStore } from './catalog.mjs';

const bytes=readFileSync(new URL('./test-fixtures/high-speed.xlsx',import.meta.url));
const expected=JSON.parse(readFileSync(new URL('./test-fixtures/high-speed.expected.json',import.meta.url),'utf8'));
const arrayBuffer = b => b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength);
const session={sessionId:'a'.repeat(64),role:'admin'};
const other={sessionId:'b'.repeat(64),role:'admin'};

function mock() {
  const db=new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./auth-schema.sql',import.meta.url),'utf8'));
  db.exec(readFileSync(new URL('./import-schema.sql',import.meta.url),'utf8'));
  db.exec(readFileSync(new URL('./catalog-schema.sql',import.meta.url),'utf8'));
  db.prepare("INSERT INTO credentials VALUES('c','admin','admin','now','g',X'01',X'02')").run();
  const insert=db.prepare("INSERT INTO sessions VALUES(?,'c','g',?)");
  insert.run(session.sessionId,Date.now()+60000);insert.run(other.sessionId,Date.now()+60000);
  const bound = (sql,args=[]) => ({
    sql,
    bind(...values) {return bound(sql,values)},
    async first() {return db.prepare(sql).get(...args) ?? null},
    async run() {const info=db.prepare(sql).run(...args);return {meta:{changes:Number(info.changes)}}},
    async all() {return {results:db.prepare(sql).all(...args)}}
  });
  const d1={prepare:sql=>bound(sql),async batch(statements){
    db.exec('BEGIN');try {const out=[];for(const s of statements) out.push(/^\s*SELECT/i.test(s.sql) ? await s.all() : await s.run());db.exec('COMMIT');return out;} catch(e){db.exec('ROLLBACK');throw e;}
  }};
  let revision=null, version='v1', draft=null;
  const snapshot={...expected,geo:{stations:{},regions:[]},version:{id:version}};
  const store={
    async admin() {return {version:{id:version},revision,draft}},
    async public() {return {...snapshot,version:{id:version}}},
    async saveDraft(mode,body) {
      if(body.baseVersion!==version || body.revision!==revision) throw Object.assign(new Error('草稿已改变'),{status:409});
      draft={...body.draft,version:{id:version}}; revision='new-revision';
      return {version:{id:version},revision,draft,history:[]};
    },
    changeRevision() {revision='changed'}, getDraft(){return draft},
  };
  return {db,d1,store};
}
const req=(path,body,type='application/json')=>new Request(`https://rail.example${path}`,{method:'POST',headers:{'Content-Type':type,'X-Filename':'high-speed.xlsx'},body});
const upload=()=>req('/api/admin/import',bytes,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
const apply=preview=>req('/api/admin/import/apply',JSON.stringify({token:preview.token,baseVersion:preview.baseVersion}));

test('parser matches original Python importer on generated merged-cell, formula and duplicate-code fixture',async()=>{
  const actual=await parseWorkbook(arrayBuffer(bytes),'high-fixture.xlsx');
  assert.deepEqual(actual,expected);
});
test('rejects invalid ZIP and limits expanded data',async()=>{
  await assert.rejects(()=>parseWorkbook(arrayBuffer(new Uint8Array([1,2,3]))),e=>e.status===422);
  const bomb=zipSync({'[Content_Types].xml':strToU8('x'),'xl/workbook.xml':strToU8('x'),'large':new Uint8Array(17*1024*1024)});
  await assert.rejects(()=>parseWorkbook(arrayBuffer(bomb)),e=>e.status===413);
});
test('preview and one-time apply preserve geography and reject other sessions',async()=>{
  const {db,d1,store}=mock(), env={DB:d1};
  assert.equal((await handleImport(upload(),env,null,store)).status,401);
  const previewRes=await handleImport(upload(),env,session,store);assert.equal(previewRes.status,200);
  const preview=await previewRes.json(); assert.equal(preview.summary.routeCount,4);
  assert.deepEqual(preview.changes,{added:0,updated:0,unchanged:4,missing:0});
  assert.equal((await handleImport(apply(preview),env,other,store)).status,409);
  const result=await handleImport(apply(preview),env,session,store);assert.equal(result.status,200);
  assert.deepEqual(store.getDraft().geo,{stations:{},regions:[]});
  assert.equal((await handleImport(apply(preview),env,session,store)).status,409);
  db.close();
});
test('expired previews and changes to draft or session cannot be applied',async()=>{
  const {db,d1,store}=mock(), env={DB:d1};
  let preview=await (await handleImport(upload(),env,session,store)).json();
  db.prepare('UPDATE import_previews SET expires_at=?').run(Date.now()-1);
  assert.equal((await handleImport(apply(preview),env,session,store)).status,409);
  preview=await (await handleImport(upload(),env,session,store)).json();store.changeRevision();
  assert.equal((await handleImport(apply(preview),env,session,store)).status,409);
  assert.equal(store.getDraft(),null);
  preview=await (await handleImport(upload(),env,session,store)).json();
  db.prepare('DELETE FROM sessions WHERE token_hash=?').run(session.sessionId);
  assert.equal((await handleImport(apply(preview),env,session,store)).status,409);
  db.close();
});
test('two concurrent applications consume only one preview',async()=>{
  const {db,d1,store}=mock(),env={DB:d1};
  const preview=await (await handleImport(upload(),env,session,store)).json();
  const results=await Promise.all([handleImport(apply(preview),env,session,store),handleImport(apply(preview),env,session,store)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);db.close();
});

test('import publishes no data until real D1 catalog draft is published',async()=>{
  const {db,d1}=mock(),env={DB:d1};
  const store=createCatalogStore(d1), seed={...structuredClone(expected),geo:{stations:{},regions:[]}};
  seed.routes[0].code='G-BEFORE';
  await store.seed('high',seed);
  const previewResponse=await handleImport(upload(),env,session,store);
  assert.equal(previewResponse.status,200);
  const preview=await previewResponse.json();
  const applied=await handleImport(apply(preview),env,session,store);
  assert.equal(applied.status,200);
  assert.equal((await store.public('high')).routes[0].code,'G-BEFORE');
  const draft=await store.admin('high');
  assert.equal(draft.draft.routes[0].code,expected.routes[0].code);
  await store.publish('high',{baseVersion:draft.version.id,revision:draft.revision});
  assert.equal((await store.public('high')).routes[0].code,expected.routes[0].code);
  db.close();
});
