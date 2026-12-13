import {createCatalogStore} from './catalog.mjs';
import {handleAuth, requireSession, requireSameOrigin} from './auth.mjs';
import {handleImport} from './import.mjs';

const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'};
const json=(status,body)=>new Response(JSON.stringify(body),{status,headers});
const error=(status,message)=>Object.assign(new Error(message),{status});
const publicFiles=new Set(['/','/index.html','/styles.css','/app.js','/admin.js','/map.js','/core.mjs','/modes.mjs','/network-layers.mjs','/data/administrative.json']);
async function readJson(request) {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get('Content-Type')||'')) throw error(415,'请求须使用 JSON。');
  const reader=request.body?.getReader(); if(!reader) throw error(400,'请求数据为空。');
  const chunks=[];let total=0;
  while(true) {const {value,done}=await reader.read();if(done)break; total+=value.byteLength;if(total>50*1024*1024){await reader.cancel();throw error(413,'请求数据过大。');}chunks.push(value);}
  const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  try {const data=JSON.parse(new TextDecoder().decode(bytes));if(data&&typeof data==='object'&&!Array.isArray(data))return data;}catch{}
  throw error(400,'JSON 请求格式不正确。');
}
export function createRouter(deps={}) {
  const storeFactory=deps.store??(db=>createCatalogStore(db)), auth=deps.auth??handleAuth;
  const session=deps.session??requireSession, sameOrigin=deps.sameOrigin??requireSameOrigin, importer=deps.importer??handleImport;
  return {async fetch(request,env) {
    try {
      const url=new URL(request.url),path=url.pathname,method=request.method;
      // Keep selections and cookies on the apex. Never redirect a submitted password or draft.
      if (env.PUBLIC_ORIGIN && (method==='GET'||method==='HEAD')) {
        const site=new URL(env.PUBLIC_ORIGIN);
        if (site.protocol==='https:' && (url.host==='www.'+site.host || (url.host===site.host && url.protocol==='http:')))
          return Response.redirect(site.origin+path+url.search,308);
      }
      if (!path.startsWith('/api/')) {
        if (!['GET','HEAD'].includes(method) || !(publicFiles.has(path)||/^\/assets\/[a-zA-Z0-9._/-]+$/.test(path)) || path.includes('..')) return json(404,{error:'未找到页面。'});
        return env.ASSETS.fetch(request);
      }
      if(method==='POST') sameOrigin(request,env);
      const authResponse=await auth(request,env);if(authResponse)return authResponse;
      const store=storeFactory(env.DB);
      if(method==='GET' && (path==='/api/version'||path==='/api/conventional/version')) return json(200,await store.version(path.includes('/conventional/')?'conventional':'high'));
      if(method==='GET' && (path==='/api/data'||path==='/api/conventional/data')) return json(200,await store.public(path.includes('/conventional/')?'conventional':'high'));
      if(method==='GET' && (path==='/api/admin'||path==='/api/conventional/admin')) {
        const s=await session(request,env);return json(200,{...await store.admin(path.includes('/conventional/')?'conventional':'high'),role:s.role});
      }
      if(method==='POST' && ['/api/admin/import','/api/admin/import/apply'].includes(path)) return await importer(request,env,await session(request,env),store);
      const match=path.match(/^\/api\/(conventional\/)?admin\/(draft|commit|publish|rollback)$/);
      if(method==='POST'&&match) {
        const s=await session(request,env),mode=match[1]?'conventional':'high',body=await readJson(request);
        const action={draft:'saveDraft',commit:'saveAndPublish',publish:'publish',rollback:'rollback'}[match[2]];
        return json(200,{...await store[action](mode,body),role:s.role});
      }
      return json(404,{error:'请求路径不存在。'});
    } catch(e) {return json(Number.isInteger(e?.status)&&e.status>=400&&e.status<600?e.status:500,{error:e?.status?e.message:'服务暂时无法处理此请求。'});}
  }};
}
export default createRouter();
