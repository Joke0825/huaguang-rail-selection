import * as XLSX from 'xlsx';
import { Unzip, UnzipInflate } from 'fflate';

// Strict limits account for the Workers 128 MiB memory ceiling. Formulae are
// never evaluated: Excel's cached value is used, as in the local importer.
const MAX_UPLOAD = 8 * 1024 * 1024;
const MAX_EXPANDED = 16 * 1024 * 1024;
const MAX_ROWS = 10000, MAX_COLS = 100, PREVIEW_MS = 15 * 60 * 1000;
const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const FIELDS = {
  '序号':'group','运行车次':'code','始发站':'from','终到站':'to','始发时间':'depart','终到时间':'arrive',
  '运行时间':'duration','途径站点':'stops','途经站点':'stops','运行里程':'km','预估客流量(月/人次)':'passengers',
  '途径省份':'provinces','途经省份':'provinces','覆盖核心城市':'cities','核心线路':'corridors','车型':'trainType',
};
const KEYS = [...new Set(Object.values(FIELDS))];
const GROUP_FIELDS = new Set(['group','provinces','cities','corridors','trainType']);
class ImportError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new ImportError(status, message); };
const clean = value => String(value ?? '').trim().replace(/[\u200b\u200c\u200d\ufeff]/g, '').trim();
const station = value => { const v=clean(value).replace(/^[=＝]+/, '').trim(); return v==='上海虹桥站'?'上海虹桥':v; };
const query = value => clean(value).normalize('NFKC').replace(/\s+/gu, '').toUpperCase();
const uniq = values => [...new Set(values)];
const list = value => uniq(String(value ?? '').split(/[、,，;；\r\n]+/u).map(clean).filter(Boolean));
const text = value => String(value ?? '').trim();
const number = value => {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const v = Number(String(value).normalize('NFKC').replaceAll(',', ''));
  return Number.isFinite(v) && v >= 0 ? v : null;
};
const minutes = (value, duration = false) => {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value * 1440) : null;
  const match = /(?:^|[^\d])(\d{1,3})[:：]([0-5]\d)(?!\d)/u.exec(clean(value));
  if (!match || (!duration && +match[1] >= 24)) return null;
  return +match[1] * 60 + +match[2];
};
const time = value => value == null ? '' : `${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;
function aliases(code) {
  let prefix = '', digits = '';
  const result = [];
  for (const part of query(code).split('/')) {
    const match = /^([A-Z]+)(\d+)$/.exec(part);
    if (match) [, prefix, digits] = match;
    else if (result.length && /^\d+$/.test(part) && part.length <= digits.length) digits = digits.slice(0, digits.length-part.length) + part;
    else return [];
    result.push(prefix + digits);
  }
  return uniq(result);
}

function inspectZip(input) {
  let expanded = 0, entries = 0, sawContentTypes = false, sawWorkbook = false;
  const names = new Set();
  const unzip = new Unzip(file => {
    if (++entries > 1000) fail(413, '工作簿包含过多文件。');
    if (!file.name || file.name.length > 512 || file.name.includes('\\') || file.name.startsWith('/') || file.name.split('/').includes('..') || names.has(file.name)) fail(422, '工作簿包含重复或无效文件路径。');
    names.add(file.name);
    if (file.name === '[Content_Types].xml') sawContentTypes = true;
    if (file.name === 'xl/workbook.xml') sawWorkbook = true;
    file.ondata = (error, chunk) => {
      if (error instanceof ImportError) throw error;
      if (error) fail(422, '无法解压 Excel 工作簿。');
      expanded += chunk.length;
      if (expanded > MAX_EXPANDED) fail(413, '工作簿解压后过大，请精简文件。');
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  const bytes = new Uint8Array(input);
  try {
    for (let offset = 0; offset < bytes.length; offset += 1024) {
      unzip.push(bytes.subarray(offset, Math.min(offset+1024, bytes.length)), offset + 1024 >= bytes.length);
    }
  } catch (error) {
    if (error instanceof ImportError) throw error;
    fail(422, '请选择有效的 .xlsx 工作簿。');
  }
  if (!sawContentTypes || !sawWorkbook) fail(422, '请选择有效的 .xlsx 工作簿。');
}

const cell = (sheet,r,c) => sheet[XLSX.utils.encode_cell({r,c})];
const rawCell = value => value?.f ? '=' + value.f : value?.v ?? null;
const effectiveCell = value => value?.t === 'z' ? null : value?.v ?? null;
async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(n=>n.toString(16).padStart(2,'0')).join('');
}

export async function parseWorkbook(buffer, filename = '上传的 Excel 工作簿') {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) fail(422, '请选择有效的 .xlsx 工作簿。');
  if (buffer.byteLength > MAX_UPLOAD) fail(413, '工作簿超过 8 MB。');
  inspectZip(buffer);
  let book;
  try { book = XLSX.read(buffer, {type:'array', cellFormula:true, sheetStubs:true, sheetRows: MAX_ROWS+32}); }
  catch { fail(422, '无法读取这个 Excel 工作簿，请检查文件结构。'); }
  const sheet = book.Sheets['汇总表'];
  if (!sheet) fail(422, '工作簿缺少「汇总表」工作表。');
  let extent;
  try { extent = XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref'] || 'A1'); }
  catch { fail(422, '工作表范围无效。'); }
  if (extent.e.r >= MAX_ROWS+30 || extent.e.c >= MAX_COLS) fail(413, '工作表行数或列数超过限制。');
  let header = -1, columns = {};
  for (let row=0; row < Math.min(30,extent.e.r+1); row++) {
    const found = {};
    for (let col=0; col<=extent.e.c; col++) {
      const name = clean(effectiveCell(cell(sheet,row,col))).normalize('NFKC').replace(/\s+/gu, '');
      if (Object.hasOwn(FIELDS, name)) found[FIELDS[name]] = col;
    }
    if (['group','code','from','to','stops'].every(key=>Object.hasOwn(found,key))) {header=row;columns=found;break;}
  }
  if (header < 0) fail(422, '在「汇总表」中找不到完整列名：序号、运行车次、始发站、终到站、途径站点。');
  const merges = (sheet['!merges'] ?? []).filter(m=>m.s.c === m.e.c && m.e.r > header &&
    Object.entries(columns).some(([key,col])=>GROUP_FIELDS.has(key) && col === m.s.c));
  if (merges.length > 10000 || merges.some(m => m.e.r >= MAX_ROWS+30 || m.e.c >= MAX_COLS) || merges.reduce((n,m)=>n+m.e.r-m.s.r+1,0)>50000) fail(413, '工作表合并区域超过限制。');
  const anchors = new Map();
  for (const m of merges) for(let r=Math.max(header+1,m.s.r);r<=m.e.r;r++) anchors.set(`${r}:${m.s.c}`,m.s.r);
  const groupByAnchor = new Map(), routes=[], codeKeys=[], rawStations=new Set(), groups=new Map();
  for (let r=header+1;r<=extent.e.r;r++) {
    if (!clean(rawCell(cell(sheet,r,columns.code)))) continue;
    const raw={}, values=Object.fromEntries(KEYS.map(key=>[key,null]));
    for (const [field,col] of Object.entries(columns)) {
      raw[field] = rawCell(cell(sheet,r,col));
      const anchor = anchors.get(`${r}:${col}`) ?? r;
      const current = cell(sheet,anchor,col);
      let value = effectiveCell(current);
      if (field === 'group') {
        if (!groupByAnchor.has(anchor)) {
          let n = number(value);
          if (n == null && current?.f && /^MAX\(\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+\)\+1$/i.test(clean(current.f))) n = Math.max(0,...groupByAnchor.values())+1;
          groupByAnchor.set(anchor, Number.isInteger(n) ? n : 0);
        }
        value = groupByAnchor.get(anchor);
      }
      values[field] = value;
    }
    const code=text(values.code), key=query(code), a=aliases(code), messages=[];
    if (!a.length) messages.push('车次编号格式待核。');
    if (!values.group) messages.push('序号为空或无法识别，暂列未归组。');
    const from=station(values.from), to=station(values.to);
    const rawStops=text(values.stops).split(/(?:[-‐‑‒–—―－]+|[、,，;；→>\r\n]+)/u).map(s=>s.trim()).filter(Boolean);
    rawStops.forEach(s=>rawStations.add(s));
    const transformed=rawStops.map(station);
    if (transformed.some((s,i)=>s!==rawStops[i])) messages.push('经停列含需规范化的站名或字符，原文保留。');
    const stops=transformed.filter(Boolean);
    if (stops.length < 2) messages.push('途经站序少于两个站点。');
    let endpointConflict=false;
    for (const [label,expected,observed] of [['始发',from,stops[0]??''],['终到',to,stops.at(-1)??'']]) {
      if (!expected) messages.push(`${label}站缺失。`);
      else if (observed && expected!==observed) {endpointConflict=true;messages.push(`${label}站列为「${expected}」，经停站序为「${observed}」。`);}
    }
    const depart=minutes(values.depart), arrive=minutes(values.arrive);
    const arrivalDayOffset=depart==null || arrive==null ? 0 : Number(arrive<depart || clean(values.arrive).includes('次日') || clean(values.arrive).includes('+1'));
    const expected=depart==null || arrive==null ? null : arrive-depart+1440*arrivalDayOffset;
    let duration=minutes(values.duration,true);
    if (duration == null) duration=expected;
    else if (expected != null && duration !== expected) messages.push('表中运行时间与始终发时刻之差不一致。');
    const km=number(values.km), passengers=number(values.passengers);
    for (const [label,field,parsed] of [['始发时间','depart',depart],['终到时间','arrive',arrive],['运行里程','km',km],['预估客流量','passengers',passengers]]) if (clean(values[field]) && parsed==null) messages.push(`${label}无法识别。`);
    const route={id:'',code,aliases:a,group:values.group,from,to,depart:time(depart),arrive:time(arrive),duration:time(duration),arrivalDayOffset,stops,km,passengers,
      provinces:list(values.provinces),cities:list(values.cities),corridors:list(values.corridors),trainType:clean(values.trainType).replace(/[\r\n]+/g,' '),row:r+1,issues:messages,endpointConflict,raw};
    routes.push(route);codeKeys.push(key);
    if (!groups.has(route.group)) groups.set(route.group,{id:route.group,name:route.group?`资源组 ${String(route.group).padStart(2,'0')}`:'待归组',routeCount:0,routeIds:[],
      provinces:route.provinces,cities:route.cities,corridors:route.corridors,trainType:route.trainType});
  }
  if (!routes.length) fail(422, '工作簿没有有效车次。');
  const totals=new Map(), assigned=new Map();
  for(const key of codeKeys) totals.set(key,(totals.get(key)??0)+1);
  for(let i=0;i<routes.length;i++) {
    const route=routes[i], key=codeKeys[i], base=key.replaceAll('/','-');
    if (totals.get(key)===1) route.id=base;
    else {
      // Python json.dumps(..., ensure_ascii=False) inserts spaces after commas.
      const identity='['+[route.group,route.from,route.to,route.depart,route.arrive].map(JSON.stringify).join(', ')+']';
      const suffix=`${base}-${(await digest(identity)).slice(0,12)}`;
      const count=(assigned.get(suffix)??0)+1;assigned.set(suffix,count);route.id=count===1?suffix:`${suffix}-${count}`;
    }
    const group=groups.get(route.group);group.routeIds.push(route.id);group.routeCount++;
  }
  const issues=routes.filter(route=>route.issues.length).map(route=>({routeId:route.id,code:route.code,row:route.row,messages:route.issues}));
  const safeFilename=String(filename).replaceAll('\\','/').split('/').at(-1).slice(0,160) || '上传的 Excel 工作簿';
  return {routes,groups:[...groups.values()],summary:{sourceName:safeFilename,worksheet:'汇总表',routeCount:routes.length,groupCount:groups.size,
    slashCount:codeKeys.filter(k=>k.includes('/')).length,rawStationCount:rawStations.size,stationCount:new Set(routes.flatMap(r=>r.stops)).size,
    issueCount:issues.length,issueMessageCount:issues.reduce((n,i)=>n+i.messages.length,0),endpointConflictCount:routes.filter(r=>r.endpointConflict).length},issues};
}

const json = (status,body) => new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
async function boundedBody(request, limit) {
  const length=request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || +length > limit)) fail(413,'请求数据超出大小限制。');
  if (!request.body) fail(400,'请求数据为空。');
  const reader=request.body.getReader(), chunks=[];let total=0;
  try {
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      total+=value.byteLength;
      if (total>limit) {await reader.cancel();fail(413,'请求数据超出大小限制。');}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  if (!total) fail(400,'请求数据为空。');
  const result=new Uint8Array(total);let offset=0;
  for(const chunk of chunks) {result.set(chunk,offset);offset+=chunk.byteLength;}
  return result;
}
function stationKeys(imported,geo) {
  const aliases=geo?.stationKeyAliases, stations=geo?.stations;
  if (!aliases || typeof aliases!=='object' || !stations || typeof stations!=='object') return;
  const canonical=name => Object.hasOwn(aliases,name) && typeof aliases[name]==='string' && Object.hasOwn(stations,aliases[name]) ? aliases[name] : name;
  for (const route of imported.routes) {
    route.from=canonical(route.from);route.to=canonical(route.to);route.stops=route.stops.map(canonical);
    route.endpointConflict=!route.stops.length || !route.from || !route.to || route.from!==route.stops[0] || route.to!==route.stops.at(-1);
  }
  imported.summary.endpointConflictCount=imported.routes.filter(r=>r.endpointConflict).length;
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])]));
  return value;
}
function previewChange(before,after) {
  const old=new Map(before.map(r=>[r.id,r])), next=new Map(after.map(r=>[r.id,r]));
  const detail=route => JSON.stringify(stable(Object.fromEntries(Object.entries(route).filter(([k])=>!['row','raw','endpointConflict'].includes(k)))));
  let added=0,updated=0,unchanged=0,missing=0;
  for(const [id,route] of next) {
    if (!old.has(id)) added++;
    else if(detail(old.get(id))!==detail(route)) updated++;
    else unchanged++;
  }
  for(const id of old.keys()) if(!next.has(id)) missing++;
  return {added,updated,unchanged,missing};
}
async function current(store) {
  const admin=await store.admin('high');
  const snapshot=admin.draft ?? await store.public('high');
  if (snapshot.version?.id !== admin.version?.id) fail(409,'发布版本已改变，请重新预览。');
  return {snapshot,version:admin.version.id,revision:admin.revision ?? null};
}
function token() {
  const bytes=crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, b=>b.toString(16).padStart(2,'0')).join('');
}
function statement(db, sql, ...args) {return db.prepare(sql).bind(...args);}

// Caller must perform origin/CSRF validation and authenticate before calling.
// session.sessionId is already a SHA-256 session token hash, never the raw cookie.
export async function handleImport(request,env,session,store) {
  const path=new URL(request.url).pathname;
  if (!['/api/admin/import','/api/admin/import/apply'].includes(path)) return null;
  if (request.method !== 'POST') return json(405,{error:'请求方法不受支持。'});
  try {
    if (!session || !/^[a-f0-9]{64}$/.test(session.sessionId ?? '') || !['admin','super'].includes(session.role)) fail(401,'请先登录管理后台。');
    if (!env?.DB || !store) fail(503,'导入服务不可用。');
    if (path==='/api/admin/import') {
      const mime=(request.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
      if (![MIME,'application/octet-stream'].includes(mime)) fail(415,'请上传 .xlsx 文件。');
      let filename='上传的 Excel 工作簿';
      try {filename=decodeURIComponent(request.headers.get('x-filename') || filename);} catch { fail(400,'文件名格式不正确。'); }
      const bytes=await boundedBody(request,MAX_UPLOAD);
      const imported=await parseWorkbook(bytes.buffer,filename);
      const base=await current(store);
      stationKeys(imported,base.snapshot.geo);
      const payload=JSON.stringify(imported);
      if (new TextEncoder().encode(payload).length > 1500000) fail(413,'导入结果过大，请拆分或精简工作簿。');
      const raw=token(), hash=await digest(raw), now=Date.now();
      await env.DB.batch([
        statement(env.DB,'DELETE FROM import_previews WHERE expires_at<=?',now),
        statement(env.DB,'DELETE FROM import_previews WHERE session_id=?',session.sessionId),
        statement(env.DB,'INSERT INTO import_previews(token_hash,session_id,base_version,revision,expires_at,payload) VALUES(?,?,?,?,?,?)',hash,session.sessionId,base.version,base.revision,now+PREVIEW_MS,payload),
      ]);
      return json(200,{token:raw,baseVersion:base.version,summary:imported.summary,issues:imported.issues,changes:previewChange(base.snapshot.routes,imported.routes)});
    }
    const mime=(request.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
    if (mime!=='application/json') fail(415,'请求须使用 JSON。');
    let body;
    try {body=JSON.parse(new TextDecoder().decode(await boundedBody(request,16384)));} catch (error) {if(error instanceof ImportError) throw error;fail(400,'JSON 请求格式不正确。');}
    if (!body || typeof body!=='object' || typeof body.token!=='string' || !/^[a-f0-9]{48}$/.test(body.token)) fail(400,'请先预览上传的工作簿。');
    const hash=await digest(body.token), now=Date.now();
    // Atomic claim makes every preview single-use even with concurrent requests.
    const record=await statement(env.DB,`UPDATE import_previews SET consumed=1 WHERE token_hash=? AND session_id=? AND consumed=0 AND expires_at>?
      AND EXISTS (SELECT 1 FROM sessions s JOIN credentials c ON c.id=s.credential_id AND c.generation=s.generation WHERE s.token_hash=? AND s.expires_at>?)
      RETURNING base_version,revision,payload`,hash,session.sessionId,now,session.sessionId,now).first();
    if (!record) fail(409,'导入预览已失效，请重新上传。');
    if (body.baseVersion !== record.base_version) fail(409,'发布版本已改变，请重新预览。');
    const base=await current(store);
    if (base.version!==record.base_version || base.revision!==record.revision) fail(409,'发布版本或草稿已改变，请重新预览。');
    const imported=JSON.parse(record.payload);
    const draft={...imported,geo:base.snapshot.geo};
    const result=await store.saveAndPublish('high',{baseVersion:record.base_version,revision:record.revision,draft,label:'导入车次数据'});
    return json(200,{...result,role:session.role});
  } catch(error) {
    if (error?.status >= 400 && error.status < 600) return json(error.status,{error:error.message});
    return json(500,{error:'导入服务暂时无法处理此请求。'});
  }
}
