import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {createCatalogStore} from '../cloudflare/catalog.mjs';

const seed={routes:[{id:'G1',code:'G1',from:'甲',to:'乙',stops:['甲','乙']}],groups:[{id:1}],summary:{},issues:[],geo:{stations:{甲:{lon:100,lat:30}},regions:[]}};

test('real local D1 serializes conflicts and round-trips split snapshots',async(t)=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:"export default {fetch(){return new Response('ok')}}",d1Databases:['DB']}));
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB');
  const schema=await readFile(new URL('../cloudflare/catalog-schema.sql',import.meta.url),'utf8');
  for (const sql of schema.replace(/^\s*--.*$/gm,'').split(';').map(x=>x.trim()).filter(Boolean)) await db.prepare(sql).run();
  const store=createCatalogStore(db);
  const initial=await store.seed('high',seed);
  const a=structuredClone(initial),b=structuredClone(initial);a.summary.note='😀中'.repeat(300000);b.routes[0].code='G2';
  const outcomes=await Promise.allSettled([
    store.saveDraft('high',{baseVersion:initial.version.id,revision:null,draft:a}),
    store.saveDraft('high',{baseVersion:initial.version.id,revision:null,draft:b}),
  ]);
  assert.equal(outcomes.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(outcomes.find(result=>result.status==='rejected').reason.status,409);
  const snapshots=await db.prepare('SELECT COUNT(DISTINCT snapshot_id) n FROM catalog_parts').first();
  assert.equal(snapshots.n,2);
  let draft=await store.admin('high');
  if (draft.draft.routes[0].code === 'G1') assert.equal(draft.draft.summary.note,a.summary.note);
  else {
    draft=await store.saveDraft('high',{baseVersion:initial.version.id,revision:draft.revision,draft:a});
    assert.equal(draft.draft.summary.note,a.summary.note);
  }
  const parts=await db.prepare('SELECT MAX(length(CAST(payload AS BLOB))) largest,COUNT(*) n FROM catalog_parts').first();
  assert.ok(parts.largest<2000000 && parts.n>2);
  const published=await store.publish('high',{baseVersion:initial.version.id,revision:draft.revision});
  assert.equal((await store.public('high')).summary.note,a.summary.note);
  await store.rollback('high',{baseVersion:published.version.id,revision:null,versionId:initial.version.id});
  assert.equal((await store.public('high')).summary.note,undefined);
});
