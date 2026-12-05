// Versioned, independently editable rail catalogues backed by a D1 binding.
// Authentication and HTTP routing are deliberately handled by the caller.
const CHUNK_UNITS = 200000;
const MAX_JSON_BYTES = 50 * 1024 * 1024;
const FIELDS = ['routes','groups','summary','issues','geo'];
const MAP_COLORS = ['background','land','landAlternate','provinceBorder','cityBorder','stationText'];
const HEX = /^#[0-9a-f]{6}$/i;
const jsonObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const fail = (status,message) => { throw Object.assign(new Error(message),{status}); };
const requireValue = (condition,message) => { if (!condition) fail(422,message); };
const id = () => crypto.randomUUID();
const timestamp = () => new Date().toISOString();
function modeKey(mode) {
  if (!['high','conventional'].includes(mode)) fail(404,'线路类型不存在。');
  return mode;
}
function coordinate(point) {
  return Array.isArray(point) && point.length >= 2 && typeof point[0] === 'number' && typeof point[1] === 'number' &&
    Number.isFinite(point[0]) && Number.isFinite(point[1]) && Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 90;
}
function polygon(geometry) {
  if (!jsonObject(geometry) || !['Polygon','MultiPolygon'].includes(geometry.type) || !Array.isArray(geometry.coordinates) || !geometry.coordinates.length) return false;
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  return polygons.every(poly => Array.isArray(poly) && poly.length > 0 && poly.every(ring =>
    Array.isArray(ring) && ring.length >= 4 && ring.every(coordinate) &&
    ring[0].length === ring.at(-1).length && ring[0].every((value,index) => value === ring.at(-1)[index])));
}
function validateAppearance(appearance) {
  requireValue(jsonObject(appearance) && Object.keys(appearance).every(key => [...MAP_COLORS,'routeColors'].includes(key)), '地图外观格式不正确。');
  requireValue(MAP_COLORS.every(key => !(key in appearance) || typeof appearance[key] === 'string' && HEX.test(appearance[key])), '地图外观颜色须为六位十六进制色值。');
  const colors = Object.hasOwn(appearance,'routeColors') ? appearance.routeColors : {};
  requireValue(jsonObject(colors) && Object.entries(colors).every(([key,value]) => nonempty(key) && typeof value === 'string' && HEX.test(value)), '线路颜色须以车次 ID 对应六位十六进制色值。');
}
function prepareSnapshot(draft) {
  requireValue(jsonObject(draft) && FIELDS.every(key => Object.hasOwn(draft,key)), '草稿缺少线路、资源组或地理数据。');
  let snapshot;
  try {
    const serialized = JSON.stringify(Object.fromEntries(FIELDS.map(key => [key,draft[key]])));
    requireValue(new TextEncoder().encode(serialized).byteLength <= MAX_JSON_BYTES, '草稿超出大小限制。');
    snapshot = JSON.parse(serialized);
  } catch (error) {
    if (error?.status) throw error;
    fail(422,'草稿格式不正确。');
  }
  requireValue(Array.isArray(snapshot.routes) && snapshot.routes.length > 0 && snapshot.routes.length <= 10000, '草稿须包含有效车次。');
  const ids = new Set();
  for (const route of snapshot.routes) {
    requireValue(jsonObject(route), '车次记录格式不正确。');
    requireValue(typeof route.id === 'string' && !!route.id && !ids.has(route.id), '存在缺少 ID 或重复 ID 的车次。');
    requireValue(nonempty(route.code), `车次 ${route.id} 缺少运行编号。`);
    requireValue(Array.isArray(route.stops) && route.stops.every(nonempty), `车次 ${route.code} 的站序格式不正确。`);
    requireValue(typeof route.from === 'string' && typeof route.to === 'string', `车次 ${route.code} 的始终点格式不正确。`);
    const aliases = Object.hasOwn(route,'aliases') ? route.aliases : [];
    requireValue(Array.isArray(aliases) && aliases.every(nonempty), `车次 ${route.code} 的检索别名格式不正确。`);
    route.endpointConflict = !route.stops.length || !route.from || !route.to || route.from !== route.stops[0] || route.to !== route.stops.at(-1);
    ids.add(route.id);
  }
  requireValue(Array.isArray(snapshot.groups) && Array.isArray(snapshot.issues) && jsonObject(snapshot.summary), '资源组或导入报告格式不正确。');
  const geo = snapshot.geo;
  requireValue(jsonObject(geo) && jsonObject(geo.stations) && Array.isArray(geo.regions), '地理数据缺少站点或区域列表。');
  if ('appearance' in geo) validateAppearance(geo.appearance);
  for (const [name,station] of Object.entries(geo.stations)) {
    requireValue(nonempty(name) && jsonObject(station) && coordinate([station.lon,station.lat]), `车站「${name}」的经纬度不正确。`);
  }
  const regions = new Set();
  for (const region of geo.regions) {
    requireValue(jsonObject(region) && nonempty(region.id) && nonempty(region.name) && !regions.has(region.id), '核心区域须填写名称和唯一 ID。');
    requireValue(polygon(region.geometry), `核心区域「${region.name}」需要有效闭合的 Polygon 或 MultiPolygon。`);
    regions.add(region.id);
  }
  Object.assign(snapshot.summary,{
    routeCount:snapshot.routes.length, groupCount:snapshot.groups.length,
    slashCount:snapshot.routes.filter(route => /[/／]/u.test(route.code)).length,
    endpointConflictCount:snapshot.routes.filter(route => route.endpointConflict).length,
  });
  return snapshot;
}
function partsFor(snapshot) {
  const text = JSON.stringify(snapshot), parts=[];
  for (let offset=0; offset<text.length;) {
    let end=Math.min(offset+CHUNK_UNITS,text.length);
    const last=text.charCodeAt(end-1);
    if (end<text.length && last>=0xd800 && last<=0xdbff) end--;
    parts.push(text.slice(offset,end)); offset=end;
  }
  return parts;
}
function decodeParts(rows) {
  if (!rows.length || rows.some((row,index) => row.part_index !== index || typeof row.payload !== 'string')) fail(500,'数据快照不完整。');
  try { return JSON.parse(rows.map(row => row.payload).join('')); }
  catch { return fail(500,'数据快照无法读取。'); }
}
const versionOf = row => ({id:row.version_id,createdAt:row.created_at,label:row.label});
const results = result => result?.results ?? [];

export function createCatalogStore(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') throw new TypeError('D1 database binding required');
  const stmt = (sql,...args) => db.prepare(sql).bind(...args);
  const publicStatement = mode => stmt(`SELECT v.id AS version_id,v.created_at,v.label,p.part_index,p.payload
    FROM catalog_active a JOIN catalog_versions v ON v.id=a.current_id AND v.mode=a.mode
    JOIN catalog_parts p ON p.snapshot_id=v.snapshot_id WHERE a.mode=? ORDER BY p.part_index`,mode);
  const adminStatements = mode => [stmt(`SELECT a.current_id,a.draft_snapshot_id,a.draft_revision,v.id AS version_id,v.created_at,v.label,p.part_index,p.payload
    FROM catalog_active a JOIN catalog_versions v ON v.id=a.current_id AND v.mode=a.mode
    LEFT JOIN catalog_parts p ON p.snapshot_id=a.draft_snapshot_id WHERE a.mode=? ORDER BY p.part_index`,mode),
    stmt('SELECT id,created_at,label FROM catalog_versions WHERE mode=? ORDER BY seq DESC',mode)];
  const active = async mode => {
    const row=await stmt('SELECT current_id,draft_snapshot_id,draft_revision FROM catalog_active WHERE mode=?',mode).first();
    if (!row) fail(503,'线路数据尚未初始化。');
    return row;
  };
  const presentPublic = rows => {
    if (!rows.length) fail(503,'线路数据尚未初始化。');
    return {...decodeParts(rows),version:versionOf(rows[0])};
  };
  const presentAdmin = (rows,history) => {
    if (!rows.length) fail(503,'线路数据尚未初始化。');
    const first=rows[0], version=versionOf(first);
    const draft=first.draft_snapshot_id ? {...decodeParts(rows),version} : null;
    return {draft,history:history.map(row => ({id:row.id,createdAt:row.created_at,label:row.label})),version,revision:first.draft_revision ?? null};
  };
  const guard = () => [stmt('INSERT INTO catalog_cas_guard(value) VALUES (changes())'),stmt('DELETE FROM catalog_cas_guard')];
  const insertParts = (snapshotId,snapshot) => partsFor(snapshot).map((part,index) =>
    stmt('INSERT INTO catalog_parts(snapshot_id,part_index,payload) VALUES (?,?,?)',snapshotId,index,part));
  const checkedBatch = async statements => {
    try { return await db.batch(statements); }
    catch (error) {
      if (String(error?.message ?? error).includes('catalog_revision_guard')) fail(409,'发布版本或草稿已改变，请重新加载。');
      throw error;
    }
  };
  const checkContext = (body,row) => {
    requireValue(jsonObject(body), '请求数据须为对象。');
    if (body.baseVersion !== row.current_id) fail(409,'发布版本已改变，请刷新管理界面后重试。');
    if (!Object.hasOwn(body,'revision') || body.revision !== row.draft_revision) fail(409,'草稿已改变，请重新加载或重新预览。');
  };
  const adminResult = output => presentAdmin(results(output.at(-2)),results(output.at(-1)));
  return {
    async public(mode) {
      mode=modeKey(mode); return presentPublic(results(await publicStatement(mode).all()));
    },
    async version(mode) {
      mode=modeKey(mode); const row=await active(mode); return {id:row.current_id};
    },
    async admin(mode) {
      mode=modeKey(mode); const out=await db.batch(adminStatements(mode));
      return presentAdmin(results(out[0]),results(out[1]));
    },
    // Idempotent initialization: an existing published catalogue is never replaced.
    async seed(mode, raw) {
      mode=modeKey(mode);
      if (await stmt('SELECT mode FROM catalog_active WHERE mode=?',mode).first()) return this.public(mode);
      const snapshot=prepareSnapshot(raw), snapshotId=id(), versionId=id();
      const out=await checkedBatch([
        ...insertParts(snapshotId,snapshot),
        stmt('INSERT INTO catalog_versions(id,mode,created_at,label,snapshot_id) VALUES (?,?,?,?,?)',versionId,mode,timestamp(),'初始导入',snapshotId),
        stmt('INSERT OR IGNORE INTO catalog_active(mode,current_id) VALUES (?,?)',mode,versionId),
        ...guard(), publicStatement(mode),
      ]).catch(async error => { if (error.status===409) return null; throw error; });
      return out ? presentPublic(results(out.at(-1))) : this.public(mode);
    },
    async saveDraft(mode,body) {
      mode=modeKey(mode); const row=await active(mode); checkContext(body,row);
      const snapshot=prepareSnapshot(body.draft), snapshotId=id(), revision=id();
      const out=await checkedBatch([
        stmt('DELETE FROM catalog_parts WHERE snapshot_id=(SELECT draft_snapshot_id FROM catalog_active WHERE mode=? AND current_id=? AND draft_revision IS ?)',mode,row.current_id,row.draft_revision),
        ...insertParts(snapshotId,snapshot),
        stmt('UPDATE catalog_active SET draft_snapshot_id=?,draft_revision=? WHERE mode=? AND current_id=? AND draft_revision IS ?',snapshotId,revision,mode,row.current_id,row.draft_revision),
        ...guard(), ...adminStatements(mode),
      ]);
      return adminResult(out);
    },
    async saveAndPublish(mode,body) {
      mode=modeKey(mode); const row=await active(mode); checkContext(body,row);
      const snapshot=prepareSnapshot(body.draft),snapshotId=id(),versionId=id();
      const label=body.label || '更新线路数据';
      requireValue(typeof label === 'string' && [...label].length<=120,'版本说明限 120 字。');
      const out=await checkedBatch([
        stmt('DELETE FROM catalog_parts WHERE snapshot_id=(SELECT draft_snapshot_id FROM catalog_active WHERE mode=? AND current_id=? AND draft_revision IS ?)',mode,row.current_id,row.draft_revision),
        ...insertParts(snapshotId,snapshot),
        stmt('INSERT INTO catalog_versions(id,mode,created_at,label,snapshot_id) VALUES (?,?,?,?,?)',versionId,mode,timestamp(),label.trim() || '更新线路数据',snapshotId),
        stmt('UPDATE catalog_active SET current_id=?,draft_snapshot_id=NULL,draft_revision=NULL WHERE mode=? AND current_id=? AND draft_revision IS ?',versionId,mode,row.current_id,row.draft_revision),
        ...guard(), ...adminStatements(mode),
      ]);
      return adminResult(out);
    },
    async publish(mode,body) {
      mode=modeKey(mode); const row=await active(mode); checkContext(body,row);
      if (!row.draft_snapshot_id) fail(409,'当前没有可发布的草稿。');
      const label=body.label || '更新线路数据';
      requireValue(typeof label === 'string' && [...label].length <= 120,'版本说明限 120 字。');
      const versionId=id();
      const out=await checkedBatch([
        stmt('INSERT INTO catalog_versions(id,mode,created_at,label,snapshot_id) VALUES (?,?,?,?,?)',versionId,mode,timestamp(),label.trim() || '更新线路数据',row.draft_snapshot_id),
        stmt('UPDATE catalog_active SET current_id=?,draft_snapshot_id=NULL,draft_revision=NULL WHERE mode=? AND current_id=? AND draft_revision IS ?',versionId,mode,row.current_id,row.draft_revision),
        ...guard(), ...adminStatements(mode),
      ]);
      return adminResult(out);
    },
    async rollback(mode,body) {
      mode=modeKey(mode); const row=await active(mode); checkContext(body,row);
      requireValue(typeof body.versionId === 'string' && !!body.versionId && body.versionId !== row.current_id,'请选择可恢复的旧版本。');
      const previous=await stmt('SELECT label,snapshot_id FROM catalog_versions WHERE mode=? AND id=?',mode,body.versionId).first();
      if (!previous) fail(404,'未找到此历史版本。');
      const versionId=id();
      const out=await checkedBatch([
        stmt('DELETE FROM catalog_parts WHERE snapshot_id=(SELECT draft_snapshot_id FROM catalog_active WHERE mode=? AND current_id=? AND draft_revision IS ?)',mode,row.current_id,row.draft_revision),
        stmt('INSERT INTO catalog_versions(id,mode,created_at,label,snapshot_id) VALUES (?,?,?,?,?)',versionId,mode,timestamp(),[...`恢复 · ${previous.label}`].slice(0,120).join(''),previous.snapshot_id),
        stmt('UPDATE catalog_active SET current_id=?,draft_snapshot_id=NULL,draft_revision=NULL WHERE mode=? AND current_id=? AND draft_revision IS ?',versionId,mode,row.current_id,row.draft_revision),
        ...guard(), ...adminStatements(mode),
      ]);
      return adminResult(out);
    },
  };
}
