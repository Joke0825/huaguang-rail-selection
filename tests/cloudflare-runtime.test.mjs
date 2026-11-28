import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import https from 'node:https';
import {scryptSync} from 'node:crypto';

const root=path.resolve(import.meta.dirname,'..');
const wrangler=path.join(root,'node_modules','wrangler','bin','wrangler.js');
const request=(url,options={})=>new Promise((resolve,reject)=>{
  const req=https.request(url,{rejectUnauthorized:false,...options},res=>{let body='';res.on('data',v=>body+=v);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}));});
  req.on('error',reject);if(options.body)req.write(options.body);req.end();
});
test('local Cloudflare runtime reads both databases and authenticates over HTTPS', {timeout:60000}, async(t)=>{
  const temp=await mkdtemp(path.join(tmpdir(),'rail-runtime-'));let child;
  t.after(async()=>{child?.kill('SIGTERM');await rm(temp,{recursive:true,force:true});});
  const execute=file=>execFileSync(process.execPath,[wrangler,'d1','execute','DB','--local','--persist-to',temp,'--file',file],{cwd:root,stdio:'ignore'});
  for(const name of ['auth','catalog','import']) execute(path.join(root,'cloudflare',name+'-schema.sql'));
  const salt=Buffer.alloc(24,1),digest=scryptSync('local-test-password',salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
  const snapshot=code=>JSON.stringify({routes:[{id:code,code,from:'甲',to:'乙',stops:['甲','乙']}],groups:[],summary:{},issues:[],geo:{stations:{},regions:[]}});
  let sql='';
  for(const [mode,code] of [['high','G1'],['conventional','K1']]) {
    sql+=`INSERT INTO catalog_parts VALUES('${mode}',0,'${snapshot(code)}'); INSERT INTO catalog_versions(id,mode,created_at,label,snapshot_id) VALUES('${mode}','${mode}','2026','test','${mode}'); INSERT INTO catalog_active(mode,current_id) VALUES('${mode}','${mode}');`;
  }
  sql+=`INSERT INTO credentials VALUES('test','Test','admin','2026','generation',X'${salt.toString('hex')}',X'${digest.toString('hex')}');`;
  const seed=path.join(temp,'seed.sql');await writeFile(seed,sql,{mode:0o600});execute(seed);
  const server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));
  const origin=`https://127.0.0.1:${port}`;
  child=spawn(process.execPath,[wrangler,'dev','--local','--port',String(port),'--local-protocol','https','--var',`PUBLIC_ORIGIN:${origin}`,'--persist-to',temp],{cwd:root,stdio:'ignore'});
  let ready=false;for(let i=0;i<100&&!ready;i++){try{await request(origin+'/api/data');ready=true;}catch{await new Promise(r=>setTimeout(r,100));}}
  assert.ok(ready,'local Worker did not start');
  for(const [url,code] of [['/api/data','G1'],['/api/conventional/data','K1']]){const res=await request(origin+url);assert.equal(res.status,200);assert.equal(JSON.parse(res.body).routes[0].code,code);}
  assert.equal((await request(origin+'/server.py')).status,404);
  const body=JSON.stringify({password:'local-test-password'});
  const headers={Origin:origin,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),'CF-Connecting-IP':'203.0.113.9'};
  const login=await request(origin+'/api/login',{method:'POST',headers,body});assert.equal(login.status,200,login.body);
  assert.match(login.headers['set-cookie'][0],/HttpOnly; SameSite=Strict; Secure/);
  headers.Origin='https://attacker.example';assert.equal((await request(origin+'/api/login',{method:'POST',headers,body})).status,403);
});
