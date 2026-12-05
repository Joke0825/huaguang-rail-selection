import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {createCatalogStore} from '../cloudflare/catalog.mjs';

// Exercise the real SQLite engine and D1's transactional batch contract locally.
class LocalD1 {
  constructor(schema) { this.db = new DatabaseSync(':memory:'); this.db.exec(schema); }
  prepare(sql) {
    const db = this.db;
    const statement = { sql, values:[], bind(...values) { this.values=values; return this; },
      async all() { return {results:db.prepare(sql).all(...this.values),meta:{}}; },
      async first() { return db.prepare(sql).get(...this.values) ?? null; },
      async run() { const result=db.prepare(sql).run(...this.values); return {meta:{changes:result.changes}}; } };
    return statement;
  }
  async batch(statements) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out=[];
      for (const stmt of statements) {
        const query=this.db.prepare(stmt.sql);
        if (/^\s*(SELECT|WITH)\b/i.test(stmt.sql)) out.push({results:query.all(...stmt.values),meta:{}});
        else {const info=query.run(...stmt.values);out.push({results:[],meta:{changes:info.changes}});}
      }
      this.db.exec('COMMIT'); return out;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
const schema = await readFile(new URL('../cloudflare/catalog-schema.sql',import.meta.url),'utf8');
const original = () => ({routes:[{id:'G1',code:'G1',from:'甲',to:'乙',stops:['甲','乙']}],groups:[{id:1}],summary:{},issues:[],geo:{stations:{甲:{lon:100,lat:30}},regions:[]}});
async function setup() {
  const db=new LocalD1(schema); const store=createCatalogStore(db);
  await store.seed('high',original());
  await store.seed('conventional',{...original(),routes:[{id:'K1',code:'K1',from:'甲',to:'乙',stops:['甲','乙']}]});
  return {db,store};
}

test('two modes retain independent draft, publish, history, and rollback',async()=>{
  const {store}=await setup();
  const high=await store.public('high'), other=await store.public('conventional');
  const update=structuredClone(high); update.routes[0].code='G2';
  const draft=await store.saveDraft('high',{baseVersion:high.version.id,revision:null,draft:update});
  assert.equal(draft.draft.routes[0].code,'G2');
  assert.equal((await store.public('high')).routes[0].code,'G1');
  const published=await store.publish('high',{baseVersion:high.version.id,revision:draft.revision,label:'更改'});
  assert.equal((await store.public('high')).routes[0].code,'G2');
  assert.equal((await store.public('conventional')).version.id,other.version.id);
  assert.equal(published.draft,null); assert.equal(published.history.length,2);
  await assert.rejects(store.rollback('conventional',{baseVersion:other.version.id,revision:null,versionId:high.version.id}),{status:404});
  await store.rollback('high',{baseVersion:published.version.id,revision:null,versionId:high.version.id});
  assert.equal((await store.public('high')).routes[0].code,'G1');
});

test('simultaneous stale revisions cannot both overwrite the same draft',async()=>{
  const {store}=await setup(); const current=await store.public('high');
  const a=structuredClone(current), b=structuredClone(current);a.routes[0].code='G2';b.routes[0].code='G3';
  const attempts=await Promise.allSettled([store.saveDraft('high',{baseVersion:current.version.id,revision:null,draft:a}),store.saveDraft('high',{baseVersion:current.version.id,revision:null,draft:b})]);
  assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(attempts.find(x=>x.status==='rejected').reason.status,409);
  assert.ok(['G2','G3'].includes((await store.admin('high')).draft.routes[0].code));
});

test('missing revision cannot overwrite an existing shared draft',async()=>{
  const {store}=await setup(); const current=await store.public('high');
  await store.saveDraft('high',{baseVersion:current.version.id,revision:null,draft:current});
  await assert.rejects(store.saveDraft('high',{baseVersion:current.version.id,draft:current}),{status:409});
});

test('large UTF-8 snapshot is split and round trips without exceeding D1 row limit',async()=>{
  const {db,store}=await setup();const data=await store.public('high');
  data.summary.notes='😀中'.repeat(450000);
  const draft=await store.saveDraft('high',{baseVersion:data.version.id,revision:null,draft:data});
  assert.equal(draft.draft.summary.notes,data.summary.notes);
  const count=db.db.prepare('SELECT COUNT(*) n, MAX(length(CAST(payload AS BLOB))) largest FROM catalog_parts').get();
  assert.ok(count.n>2); assert.ok(count.largest<2000000);
});

test('invalid snapshots are rejected without replacing an existing draft',async()=>{
  const {store}=await setup(); const current=await store.public('high');
  const first=await store.saveDraft('high',{baseVersion:current.version.id,revision:null,draft:current});
  const invalid=structuredClone(current);invalid.geo.stations.甲.lon=500;
  await assert.rejects(store.saveDraft('high',{baseVersion:current.version.id,revision:first.revision,draft:invalid}),{status:422});
  assert.equal((await store.admin('high')).revision,first.revision);
});

test('failed compare-and-swap rolls back new chunks and leaves no orphan snapshot',async()=>{
  const {db,store}=await setup(); const current=await store.public('high');
  const a=structuredClone(current), b=structuredClone(current); a.summary.extra='甲'.repeat(250000); b.summary.extra='乙'.repeat(250000);
  const results=await Promise.allSettled([store.saveDraft('high',{baseVersion:current.version.id,revision:null,draft:a}),store.saveDraft('high',{baseVersion:current.version.id,revision:null,draft:b})]);
  assert.equal(results.filter(entry=>entry.status==='fulfilled').length,1);
  assert.equal(db.db.prepare('SELECT COUNT(DISTINCT snapshot_id) AS n FROM catalog_parts').get().n,3);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM catalog_cas_guard').get().n,0);
});

test('stale publishing, malformed aliases and unknown modes are rejected',async()=>{
  const {store}=await setup(); const current=await store.public('high');
  const first=await store.saveDraft('high',{baseVersion:current.version.id,revision:null,draft:current});
  await assert.rejects(store.publish('high',{baseVersion:current.version.id,revision:null}),{status:409});
  const invalid=structuredClone(current); invalid.routes[0].aliases=null;
  await assert.rejects(store.saveDraft('high',{baseVersion:current.version.id,revision:first.revision,draft:invalid}),{status:422});
  await assert.rejects(store.public('not-a-mode'),{status:404});
  assert.equal((await store.admin('high')).revision,first.revision);
});

test('production seed datasets validate and remain isolated',async()=>{
  const db=new LocalD1(schema),store=createCatalogStore(db);
  const load=async name => JSON.parse(await readFile(new URL(`../data/${name}.json`,import.meta.url),'utf8'));
  const [high,base,conventional,conventionalGeo]=await Promise.all(['routes','geo','conventional','conventional-geo'].map(load));
  const baseFields=Object.fromEntries(['provinces','henanCities','regions'].filter(k=>k in base).map(k=>[k,base[k]]));
  const first=await store.seed('high',{...high,geo:base});
  const second=await store.seed('conventional',{...conventional,geo:{...baseFields,...conventionalGeo}});
  assert.equal(first.routes.length,345);assert.equal(second.routes.length,107);
  assert.equal((await store.seed('high',{bad:'ignored'})).version.id,first.version.id);
  assert.equal((await store.public('conventional')).geo.corridors.features.length,0);
});

test('saving atomically publishes, rejects concurrent edits, and retains rollback history',async()=>{
  const {store}=await setup();
  const before=await store.public('high');
  const a=structuredClone(before),b=structuredClone(before);a.routes[0].code='G2';b.routes[0].code='G3';
  const outcomes=await Promise.allSettled([
    store.saveAndPublish('high',{baseVersion:before.version.id,revision:null,draft:a}),
    store.saveAndPublish('high',{baseVersion:before.version.id,revision:null,draft:b}),
  ]);
  assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(outcomes.find(x=>x.status==='rejected').reason.status,409);
  const current=await store.public('high'),admin=await store.admin('high');
  assert.ok(['G2','G3'].includes(current.routes[0].code));
  assert.equal(admin.version.id,current.version.id);
  assert.equal(admin.draft,null);
  assert.equal(admin.history.length,2);
  assert.equal((await store.version('high')).id,current.version.id);
  await store.rollback('high',{baseVersion:current.version.id,revision:null,versionId:before.version.id});
  assert.equal((await store.public('high')).routes[0].code,'G1');
});
