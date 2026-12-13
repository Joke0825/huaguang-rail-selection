import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

const SESSION_MS=8*60*60*1000, WINDOW_MS=60*1000, MAX_ATTEMPTS=10, MAX_CREDENTIALS=20;
const fail=(status,message)=>Object.assign(new Error(message),{status});
const hash=(value)=>createHash('sha256').update(value).digest('hex');
const token=()=>randomBytes(32).toString('base64url');
const uuid=()=>randomBytes(16).toString('hex');
const derive=(password,salt)=>scryptSync(Buffer.from(password,'utf8'),Buffer.from(salt),32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
const check=(password,record)=>timingSafeEqual(derive(password,record.salt),Buffer.from(record.digest));
const bind=(db,sql,...args)=>db.prepare(sql).bind(...args);
const changes=(result)=>Number(result?.meta?.changes ?? 0);

function configuredOrigin(value) {
  let parsed;
  try {parsed=new URL(value);} catch {throw fail(503,'公网地址尚未配置。');}
  if (parsed.protocol!=='https:' || parsed.origin!==value || parsed.username || parsed.password || parsed.pathname!=='/' || parsed.search || parsed.hash)
    throw fail(503,'公网地址配置不正确。');
  return parsed.origin;
}
function assertHost(request,env) {
  const origin=new URL(request.url).origin;
  if (origin!==configuredOrigin(env.PUBLIC_ORIGIN) &&
      (!env.WORKERS_ORIGIN || origin!==configuredOrigin(env.WORKERS_ORIGIN)))
    throw fail(403,'请求主机不匹配。');
  return origin;
}
export function requireSameOrigin(request,env) {
  const origin=assertHost(request,env);
  if (!['GET','HEAD','OPTIONS'].includes(request.method) &&
      (request.headers.get('Origin')!==origin || request.headers.get('Sec-Fetch-Site')==='cross-site'))
    throw fail(403,'请从当前页面提交管理操作。');
}
function password(value,{newPassword=false}={}) {
  if (typeof value!=='string' || !value.length || Buffer.byteLength(value,'utf8')>1024 || (newPassword && [...value].length<12))
    throw fail(422,newPassword ? '密码须至少为 12 个字符，且不能超过 1024 个 UTF-8 字节。' : '密码格式不正确。');
  return value;
}
function label(value) {
  if (typeof value!=='string' || !value.trim() || [...value.trim()].length>80 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value))
    throw fail(422,'管理员称谓须为 1 至 80 个可打印字符。');
  return value.trim();
}
async function readJSON(request) {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get('Content-Type') ?? '')) throw fail(415,'请求须使用 JSON。');
  const declared=request.headers.get('Content-Length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared)>16384)) throw fail(413,'请求数据为空或超出大小限制。');
  const reader=request.body?.getReader();
  if (!reader) throw fail(413,'请求数据为空或超出大小限制。');
  const chunks=[]; let length=0;
  while (true) {
    const {value,done}=await reader.read();
    if (done) break;
    length+=value.byteLength;
    if (length>16384) {await reader.cancel(); throw fail(413,'请求数据为空或超出大小限制。');}
    chunks.push(value);
  }
  if (!length) throw fail(413,'请求数据为空或超出大小限制。');
  const text=Buffer.concat(chunks).toString('utf8');
  try {const value=JSON.parse(text);if (value && typeof value==='object' && !Array.isArray(value)) return value;}
  catch { /* invalid JSON */ }
  throw fail(400,'JSON 请求格式不正确。');
}
function cookieValue(request) {
  const matches=(request.headers.get('Cookie') ?? '').split(';').map((part)=>part.trim()).filter((part)=>part.startsWith('rail_session='));
  if (matches.length!==1) return null;
  const value=matches[0].slice('rail_session='.length);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}
const sessionCookie=(value,age)=>`rail_session=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict; Secure`;
function response(data,status=200,cookie) {
  const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
  if (cookie) headers['Set-Cookie']=cookie;
  return new Response(JSON.stringify(data),{status,headers});
}
async function credentials(db) {
  return (await bind(db,'SELECT id,label,role,created_at,generation,salt,digest FROM credentials ORDER BY id').all()).results;
}
function publicCredentials(rows) {return rows.map(({id,label,role,created_at})=>({id,label,role,createdAt:created_at}));}
async function authenticate(db, candidate) {
  const rows=await credentials(db);
  if (!rows.length) throw fail(503,'管理员尚未初始化。');
  let match=null;
  for (const row of rows) if (check(candidate,row)) match=row;
  return match;
}

// Only a trusted offline setup/migration tool may call this function; it is not an HTTP route.
export async function bootstrapCredentials(env,{adminPassword,superPassword,adminLabel='普通管理员',superLabel='超级管理员'}) {
  const admin=password(adminPassword,{newPassword:true}), supervisor=password(superPassword,{newPassword:true});
  const adminName=label(adminLabel),superName=label(superLabel);
  if (admin===supervisor || adminName.toLowerCase()===superName.toLowerCase()) throw fail(409,'普通与超级管理员须使用不同密码和称谓。');
  const saltA=randomBytes(24),saltS=randomBytes(24),now=new Date().toISOString();
  const result=await bind(env.DB,`INSERT INTO credentials(id,label,role,created_at,generation,salt,digest)
    SELECT ?,?,'admin',?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM credentials)
    UNION ALL SELECT ?,?,'super',?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM credentials)`,
    'primary-admin',adminName,now,uuid(),saltA,derive(admin,saltA),
    'primary-super',superName,now,uuid(),saltS,derive(supervisor,saltS)).run();
  if (changes(result)!==2) throw fail(409,'管理员已经初始化。');
  await bind(env.DB,'UPDATE auth_meta SET revision=revision+1 WHERE singleton=1').run();
}

export async function requireSession(request,env) {
  assertHost(request,env);
  const raw=cookieValue(request);
  if (!raw) throw fail(401,'请先登录管理后台。');
  const sessionId=hash(raw);
  const row=await bind(env.DB,`SELECT s.credential_id,s.generation,c.role FROM sessions s JOIN credentials c
    ON c.id=s.credential_id AND c.generation=s.generation WHERE s.token_hash=? AND s.expires_at>?`,sessionId,Date.now()).first();
  if (!row) throw fail(401,'请先登录管理后台。');
  return {sessionId,credentialId:row.credential_id,generation:row.generation,role:row.role};
}
async function requireSuper(request,env) {
  const session=await requireSession(request,env);
  if (session.role!=='super') throw fail(403,'只有超级管理员可管理后台密码。');
  return session;
}
async function rateLimit(request,db) {
  // CF-Connecting-IP is injected by Cloudflare; fail closed if it is unavailable.
  const ip=request.headers.get('CF-Connecting-IP');
  if (!ip || !/^[a-f0-9:.]{3,45}$/i.test(ip)) throw fail(503,'无法验证请求来源。');
  const now=Date.now(),key=hash(ip);
  await bind(db,'DELETE FROM login_attempts WHERE window_start<?',now-WINDOW_MS*2).run();
  const record=await bind(db,`INSERT INTO login_attempts(key,window_start,attempts) VALUES(?,?,1)
    ON CONFLICT(key) DO UPDATE SET window_start=CASE WHEN window_start<=? THEN excluded.window_start ELSE window_start END,
    attempts=CASE WHEN window_start<=? THEN 1 ELSE attempts+1 END RETURNING attempts`,key,now,now-WINDOW_MS,now-WINDOW_MS).first();
  if (record.attempts>MAX_ATTEMPTS) throw fail(429,'登录尝试过多，请稍后重试。');
}
async function addCredential(db,session,body) {
  const name=label(body.label), candidate=password(body.password,{newPassword:true});
  for (let tries=0;tries<3;tries++) {
    const meta=await bind(db,'SELECT revision FROM auth_meta WHERE singleton=1').first();
    const rows=await credentials(db);
    if (rows.length>=MAX_CREDENTIALS) throw fail(429,'管理员数量已达上限。');
    if (rows.some((entry)=>entry.label.toLowerCase()===name.toLowerCase())) throw fail(409,'管理员称谓已存在。');
    if (rows.some((entry)=>check(candidate,entry))) throw fail(409,'此密码已用于另一个管理员。');
    const salt=randomBytes(24),digest=derive(candidate,salt);
    try {
      const result=await db.batch([
        bind(db,`INSERT INTO credentials(id,label,role,created_at,generation,salt,digest)
          SELECT ?,?,'admin',?,?,?,? WHERE (SELECT revision FROM auth_meta WHERE singleton=1)=?
          AND EXISTS (SELECT 1 FROM sessions s JOIN credentials c ON s.credential_id=c.id AND s.generation=c.generation
            WHERE s.token_hash=? AND s.expires_at>? AND c.role='super')`,uuid(),name,new Date().toISOString(),uuid(),salt,digest,meta.revision,session.sessionId,Date.now()),
        bind(db,'UPDATE auth_meta SET revision=revision+1 WHERE singleton=1 AND revision=?',meta.revision),
      ]);
      if (changes(result[0])===1) return publicCredentials(await credentials(db));
      const still=await bind(db,`SELECT 1 AS ok FROM sessions s JOIN credentials c ON c.id=s.credential_id AND c.generation=s.generation
        WHERE s.token_hash=? AND s.expires_at>? AND c.role='super'`,session.sessionId,Date.now()).first();
      if (!still) throw fail(401,'请先登录管理后台。');
    } catch (error) {
      if (error.status) throw error;
      if (/UNIQUE constraint failed/i.test(String(error))) throw fail(409,'管理员称谓已存在。');
      throw error;
    }
  }
  throw fail(409,'管理员信息已改变，请重试。');
}
async function removeCredential(db,session,body) {
  if (typeof body.id!=='string' || !body.id) throw fail(422,'请选择要移除的普通管理员。');
  const target=await bind(db,'SELECT role FROM credentials WHERE id=?',body.id).first();
  if (!target) throw fail(404,'未找到此管理员。');
  if (target.role!=='admin') throw fail(403,'超级管理员不可在后台移除。');
  const now=Date.now();
  const result=await db.batch([
    bind(db,`DELETE FROM credentials WHERE id=? AND role='admin' AND EXISTS (SELECT 1 FROM sessions s JOIN credentials c
      ON c.id=s.credential_id AND c.generation=s.generation WHERE s.token_hash=? AND s.expires_at>? AND c.role='super')`,body.id,session.sessionId,now),
    bind(db,'UPDATE auth_meta SET revision=revision+1 WHERE singleton=1'),
  ]);
  if (changes(result[0])!==1) throw fail(401,'请先登录管理后台。');
  return publicCredentials(await credentials(db));
}

export async function handleAuth(request,env) {
  const url=new URL(request.url),path=url.pathname,method=request.method;
  if (!['/api/login','/api/logout','/api/admin/credentials','/api/admin/credentials/remove'].includes(path)) return null;
  if (!((path==='/api/admin/credentials' && (method==='GET'||method==='POST')) ||
        (path!=='/api/admin/credentials' && method==='POST'))) return null;
  try {
    requireSameOrigin(request,env);
    if (path==='/api/login') {
      await rateLimit(request,env.DB);
      const body=await readJSON(request);
      let candidate;
      try {candidate=password(body.password);} catch {throw fail(401,'管理密码不正确。');}
      const credential=await authenticate(env.DB,candidate);
      if (!credential) throw fail(401,'管理密码不正确。');
      const raw=token(),sessionId=hash(raw),now=Date.now();
      await bind(env.DB,'INSERT INTO sessions(token_hash,credential_id,generation,expires_at) VALUES(?,?,?,?)',sessionId,credential.id,credential.generation,now+SESSION_MS).run();
      return response({ok:true,role:credential.role},200,sessionCookie(raw,SESSION_MS/1000));
    }
    if (path==='/api/logout') {
      const session=await requireSession(request,env);
      await bind(env.DB,'DELETE FROM sessions WHERE token_hash=?',session.sessionId).run();
      return response({ok:true},200,sessionCookie('',0));
    }
    const session=await requireSuper(request,env);
    if (path==='/api/admin/credentials' && method==='GET') return response({credentials:publicCredentials(await credentials(env.DB))});
    const body=await readJSON(request);
    return response({credentials:path.endsWith('/remove') ? await removeCredential(env.DB,session,body) : await addCredential(env.DB,session,body)});
  } catch (error) {
    if (!error.status) return response({error:'服务暂时无法处理此请求。'},500);
    return response({error:error.message},error.status);
  }
}
