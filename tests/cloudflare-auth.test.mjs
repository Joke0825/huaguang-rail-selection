import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handleAuth, requireSession, requireSameOrigin, bootstrapCredentials} from '../cloudflare/auth.mjs';

class DB {
  constructor() {this.db=new DatabaseSync(':memory:'); this.db.exec(readFileSync(new URL('../cloudflare/auth-schema.sql',import.meta.url),'utf8'));}
  prepare(sql) {
    const db=this.db;
    return {bind(...values) {return {
      async first() {return db.prepare(sql).get(...values) ?? null;},
      async all() {return {results:db.prepare(sql).all(...values)};},
      async run() {const r=db.prepare(sql).run(...values); return {meta:{changes:Number(r.changes)}};},
      sql,values,
    };}};
  }
  async batch(statements) {
    this.db.exec('BEGIN IMMEDIATE');
    try {const results=statements.map(({sql,values})=>{const r=this.db.prepare(sql).run(...values); return {meta:{changes:Number(r.changes)}};});this.db.exec('COMMIT');return results;}
    catch (error) {this.db.exec('ROLLBACK');throw error;}
  }
}
const origin='https://rail.example.com';
const initial={adminPassword:'ordinary-password-123',superPassword:'super-password-456'};
const env=()=>({DB:new DB(),PUBLIC_ORIGIN:origin});
function req(path,{method='GET',body,cookie,originHeader=origin,ip='203.0.113.22',site='same-origin'}={}) {
  const headers={'Origin':originHeader,'CF-Connecting-IP':ip,'Sec-Fetch-Site':site};
  if (cookie) headers.Cookie=cookie;
  if (body!==undefined) headers['Content-Type']='application/json';
  return new Request(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
}
async function login(e,password=initial.adminPassword,ip='203.0.113.22') {
  const r=await handleAuth(req('/api/login',{method:'POST',body:{password},ip}),e);
  assert.equal(r.status,200);
  return r.headers.get('set-cookie').split(';')[0];
}

test('bootstrap requires explicit credentials and cannot reset existing accounts',async()=>{
  const e=env();
  await assert.rejects(bootstrapCredentials(e,{adminPassword:'short',superPassword:initial.superPassword}),{status:422});
  await bootstrapCredentials(e,initial);
  await assert.rejects(bootstrapCredentials(e,initial),{status:409});
  assert.equal((await handleAuth(req('/api/login',{method:'POST',body:{password:initial.adminPassword}}),e)).status,200);
});

test('secure session contract, CSRF and logout',async()=>{
  const e=env(); await bootstrapCredentials(e,initial);
  const loginResponse=await handleAuth(req('/api/login',{method:'POST',body:{password:initial.adminPassword}}),e);
  assert.equal(loginResponse.status,200);
  const header=loginResponse.headers.get('set-cookie');
  for (const flag of ['HttpOnly','Secure','SameSite=Strict','Max-Age=28800']) assert.ok(header.includes(flag));
  const cookie=header.split(';')[0];
  const session=await requireSession(req('/api/admin',{cookie}),e);
  assert.equal(session.role,'admin'); assert.notEqual(session.sessionId,cookie.split('=')[1]);
  assert.throws(()=>requireSameOrigin(req('/api/login',{method:'POST',body:{},originHeader:'https://attacker.example'}),e),{status:403});
  const logout=await handleAuth(req('/api/logout',{method:'POST',body:{},cookie}),e);
  assert.equal(logout.status,200); assert.ok(logout.headers.get('set-cookie').includes('Secure'));
  await assert.rejects(requireSession(req('/api/admin',{cookie}),e),{status:401});
});

test('production and workers.dev allow only their own origin for login and writes',async()=>{
  const old='https://rail.example.workers.dev';
  const e={...env(),WORKERS_ORIGIN:old};
  await bootstrapCredentials(e,initial);
  for (const site of [origin,old]) {
    const loginRequest=new Request(site+'/api/login',{
      method:'POST',headers:{Origin:site,'Content-Type':'application/json','CF-Connecting-IP':'203.0.113.22'},
      body:JSON.stringify({password:initial.adminPassword})
    });
    const result=await handleAuth(loginRequest,e);
    assert.equal(result.status,200);
    const cookie=result.headers.get('set-cookie').split(';')[0];
    const session=await requireSession(new Request(site+'/api/admin',{headers:{Cookie:cookie}}),e);
    assert.equal(session.role,'admin');
    for (const other of [site===old?origin:old,'null','https://unlisted.example']) {
      const cross=new Request(site+'/api/admin/commit',{method:'POST',headers:{Origin:other}});
      assert.throws(()=>requireSameOrigin(cross,e),{status:403});
    }
  }
  for (const host of ['http://rail.example.com','https://rail.example.com.other.example','https://www.rail.example.com']) {
    const foreign=new Request(host+'/api/login',{method:'POST',headers:{Origin:host}});
    assert.throws(()=>requireSameOrigin(foreign,e),{status:403});
  }
  assert.throws(()=>requireSameOrigin(req('/api/admin'),{...e,PUBLIC_ORIGIN:''}),{status:503});
});

test('ordinary admins cannot manage credentials; removed user is revoked immediately',async()=>{
  const e=env(); await bootstrapCredentials(e,initial);
  const admin=await login(e), sup=await login(e,initial.superPassword);
  assert.equal((await handleAuth(req('/api/admin/credentials',{cookie:admin}),e)).status,403);
  let result=await handleAuth(req('/api/admin/credentials',{method:'POST',cookie:sup,body:{label:'新管理员',password:'new-admin-password-789'}}),e);
  assert.equal(result.status,200);
  const added=(await result.json()).credentials.find(x=>x.label==='新管理员'); assert.equal(added.role,'admin');
  const newCookie=await login(e,'new-admin-password-789');
  result=await handleAuth(req('/api/admin/credentials/remove',{method:'POST',cookie:sup,body:{id:added.id}}),e);
  assert.equal(result.status,200);
  await assert.rejects(requireSession(req('/api/admin',{cookie:newCookie}),e),{status:401});
});

test('invalid and expired sessions are rejected; login attempts are limited',async()=>{
  const e=env(); await bootstrapCredentials(e,initial);
  const cookie=await login(e);
  e.DB.db.prepare('UPDATE sessions SET expires_at=?').run(Date.now()-1);
  await assert.rejects(requireSession(req('/api/admin',{cookie}),e),{status:401});
  for(let i=0;i<10;i++) assert.equal((await handleAuth(req('/api/login',{method:'POST',body:{password:'invalid-password'},ip:'203.0.113.100'}),e)).status,401);
  assert.equal((await handleAuth(req('/api/login',{method:'POST',body:{password:'invalid-password'},ip:'203.0.113.100'}),e)).status,429);
});

test('existing Python scrypt credentials retain byte-for-byte login compatibility',async()=>{
  const e=env(), salt=Uint8Array.from({length:24},(_,index)=>index);
  const digest=Buffer.from('84141c0b2107cc2c7ca1b2442424e0539213e06d8adfaa050aa24ca8d55d9155','hex');
  e.DB.db.prepare('INSERT INTO credentials VALUES(?,?,?,?,?,?,?)').run('legacy','原管理员','admin','2026-01-01','g1',salt,digest);
  const response=await handleAuth(req('/api/login',{method:'POST',body:{password:'python-test-pass'}}),e);
  assert.equal(response.status,200); assert.equal((await response.json()).role,'admin');
});

test('oversized login body is rejected and non-auth routes pass through',async()=>{
  const e=env(); await bootstrapCredentials(e,initial);
  const large=await handleAuth(req('/api/login',{method:'POST',body:{password:'x'.repeat(17000)}}),e);
  assert.equal(large.status,413);
  assert.equal(await handleAuth(req('/api/data'),e),null);
});

test('two simultaneous administrator additions cannot duplicate a password',async()=>{
  const e=env(); await bootstrapCredentials(e,initial);
  const sup=await login(e,initial.superPassword);
  const make=(label)=>handleAuth(req('/api/admin/credentials',{method:'POST',cookie:sup,body:{label,password:'same-strong-password'}}),e);
  const results=await Promise.all([make('甲'),make('乙')]);
  assert.deepEqual(results.map((item)=>item.status).sort(),[200,409]);
  assert.equal(e.DB.db.prepare("SELECT count(*) AS n FROM credentials WHERE label IN ('甲','乙')").get().n,1);
});
