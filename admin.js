import { cityKey, normalizeQuery, provinceKey, searchRoutes } from './core.mjs';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const TABS = [
  ['routes', '车次'], ['stations', '站点'], ['corridors', '铁路区段'],
  ['regions', '核心区域'], ['appearance', '外观'], ['import', 'Excel 导入'],
  ['history', '版本记录'], ['credentials', '管理员密码'],
];
const SNAPSHOT_FIELDS = ['routes', 'groups', 'summary', 'issues', 'geo'];
const DEFAULT_COLOR = '#78985f';
const MAP_COLORS = [
  ['background', '地图背景', '#e6eff0'],
  ['land', '省域底色', '#f0f2e8'],
  ['landAlternate', '省域交替底色', '#ebeee3'],
  ['provinceBorder', '省级边界', '#bfcac0'],
  ['cityBorder', '市级边界', '#c8d0c3'],
  ['stationText', '站名文字', '#374c42'],
];
const COLOR_HEX = /^#[0-9a-f]{6}$/i;
const colorOr = (value, fallback) => COLOR_HEX.test(value) ? value : fallback;

function element(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null && value !== false) {
      node.setAttribute(name, value === true ? '' : String(value));
    }
  }
  node.append(...children.filter((child) => child != null));
  return node;
}

function button(label, action, { primary = false, disabled = false, submit = false } = {}) {
  const node = element('button', {
    type: submit ? 'submit' : 'button',
    class: primary ? 'button button-primary' : 'button',
    disabled,
  }, label);
  if (action) node.addEventListener('click', action);
  return node;
}

function control(name, label, value, options = {}) {
  const { type = 'text', wide, rows, attrs = {} } = options;
  const field = element(rows ? 'textarea' : 'input', { name, ...attrs, ...(rows ? { rows } : { type }) });
  if (type === 'checkbox') field.checked = Boolean(value);
  else if (type !== 'file') field.value = value ?? '';
  return element('label', { class: wide ? 'wide' : null }, label, field);
}

function formControls(fields, submitLabel, onSubmit, additionalAction) {
  const form = element('form', { class: 'admin-form' }, ...fields,
    element('div', { class: 'wide admin-actions' }, button(submitLabel, null, { primary: true, submit: true }), additionalAction));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    onSubmit(new FormData(form));
  });
  return form;
}

const get = (fields, name) => String(fields.get(name) ?? '').trim();
const words = (text) => [...new Set(text.split(/[、，,；;\s]+/u).map((entry) => entry.trim()).filter(Boolean))];
const orderedStops = (text) => text.split(/[\n\r、，,－—–-]+/u).map((entry) => entry.trim()).filter(Boolean);
const numberOrNull = (value) => value === '' ? null : Number(value);
const cleanGeometry = (geometry) => geometry?.type === 'Feature' ? geometry.geometry : geometry;

function fullCodes(code, extra) {
  let currentNumber = '';
  let currentPrefix = '';
  const expanded = [];
  for (const part of normalizeQuery(code).split('/')) {
    const match = /^([A-Z]+)(\d+)$/.exec(part);
    if (match) {
      [, currentPrefix, currentNumber] = match;
    } else if (/^\d+$/.test(part) && currentNumber.length >= part.length) {
      currentNumber = currentNumber.slice(0, currentNumber.length - part.length) + part;
    } else {
      throw new Error('请填写有效的运行车次，例如 G353 或 D7851/4。');
    }
    expanded.push(currentPrefix + currentNumber);
  }
  const codes = [...expanded, ...words(extra).map(normalizeQuery)];
  if (codes.some((key) => !/^[A-Z]+\d+$/.test(key))) throw new Error('检索别名须为完整车次编号。');
  return [...new Set(codes)];
}

function reconcileRoutes(draft) {
  const groups = new Map(draft.groups.map((group) => [group.id, { ...group, routeCount: 0, routeIds: [] }]));
  for (const route of draft.routes) {
    const group = groups.get(route.group) ?? {
      id: route.group,
      name: route.group ? `资源组 ${String(route.group).padStart(2, '0')}` : '待归组',
      routeCount: 0,
      routeIds: [],
    };
    group.routeCount += 1;
    group.routeIds.push(route.id);
    groups.set(group.id, group);
  }
  draft.groups = [...groups.values()].filter((group) => group.routeCount).sort((a, b) => a.id - b.id);
  draft.issues = draft.routes.filter((route) => route.issues?.length).map(({ id, code, row, issues }) => ({
    routeId: id, code, row, messages: issues,
  }));
  Object.assign(draft.summary, {
    routeCount: draft.routes.length,
    groupCount: draft.groups.length,
    slashCount: draft.routes.filter((route) => normalizeQuery(route.code).includes('/')).length,
    stationCount: new Set(draft.routes.flatMap((route) => route.stops)).size,
    issueCount: draft.issues.length,
    issueMessageCount: draft.issues.reduce((count, issue) => count + issue.messages.length, 0),
    endpointConflictCount: draft.routes.filter((route) => route.endpointConflict).length,
  });
}

function refreshRouteEndpoints(route) {
  const messages = (route.issues ?? []).filter((message) => !/^(始发|终到)站(列为|缺失)|^途经站序少于两个/.test(message));
  route.endpointConflict = route.stops.length < 2 || !route.from || !route.to ||
    route.from !== route.stops[0] || route.to !== route.stops.at(-1);
  if (route.stops.length < 2) messages.push('途经站序少于两个站点。');
  for (const [label, station, observed] of [
    ['始发', route.from, route.stops[0]], ['终到', route.to, route.stops.at(-1)],
  ]) {
    if (!station) messages.push(`${label}站缺失。`);
    else if (observed && station !== observed) messages.push(`${label}站列为「${station}」，经停站序为「${observed}」。`);
  }
  route.issues = messages;
}

function updateGeoSummary(draft) {
  const names = new Set(draft.routes.flatMap((route) => route.stops));
  const occurrences = {};
  for (const route of draft.routes) {
    for (const name of route.stops) {
      if (!Object.hasOwn(draft.geo.stations, name)) {
        Object.defineProperty(occurrences, name, {
          value: (Object.hasOwn(occurrences, name) ? occurrences[name] : 0) + 1,
          enumerable: true, configurable: true,
        });
      }
    }
  }
  Object.assign(draft.geo.summary ??= {}, {
    stationTokens: names.size,
    coordinateMatches: names.size - Object.keys(occurrences).length,
    missingStations: Object.keys(occurrences).sort(),
    missingOccurrences: occurrences,
    mappedCorridorCount: (draft.geo.corridors?.features ?? [])
      .filter((entry) => entry.properties?.fidelity === 'mapped-track-candidate').length,
  });
}

function parseGeometry(text, accepted) {
  let decoded;
  try {
    decoded = cleanGeometry(JSON.parse(text));
  } catch {
    throw new Error('几何内容无法解析，请粘贴有效的 GeoJSON。');
  }
  if (!accepted.includes(decoded?.type) || !Array.isArray(decoded.coordinates)) {
    throw new Error(`请提供 ${accepted.join(' 或 ')} 几何。`);
  }
  return decoded;
}

function pointIsValid(point) {
  return Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
    Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 90;
}

function isMatchingPoint(point, station) {
  return Math.abs(point[0] - station.lon) <= .03 && Math.abs(point[1] - station.lat) <= .03;
}

function newId(prefix, items) {
  let id = prefix;
  let index = 1;
  while (items.some((item) => item.id === id)) id = `${prefix}-${++index}`;
  return id;
}

async function api(path, { json, file } = {}) {
  const options = { credentials: 'same-origin', cache: 'no-store' };
  if (file) {
    Object.assign(options, {
      method: 'POST', body: file,
      headers: { 'Content-Type': XLSX, 'X-Filename': encodeURIComponent(file.name) },
    });
  } else if (json !== undefined) {
    Object.assign(options, {
      method: 'POST', body: JSON.stringify(json), headers: { 'Content-Type': 'application/json' },
    });
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('无法连接管理服务，请检查系统服务是否正在运行。');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || '操作未完成，请稍后重试。'), { status: response.status });
  return data;
}

// A station can select a city's boundary only when its administrative match is unique.
export function buildRegionCityChoices(features, stations, routes=[]) {
  const choices=(features ?? []).flatMap((feature) => {
    const props=feature.properties ?? {}, geometry=feature.geometry;
    if (!['Polygon','MultiPolygon'].includes(geometry?.type) || !props.code || !props.name) return [];
    const province=provinceKey(props.provinceName ?? props.province);
    return [{id:String(props.code),label:`${province} · ${props.fullname || props.name}`,province,
      name:props.name,fullname:props.fullname || props.name,geometry,center:props.labelCenter,stations:[]}];
  });
  const missing=[];
  const stationNames=new Set([...Object.keys(stations ?? {}),...routes.flatMap((route)=>route.stops ?? [])]);
  for (const name of stationNames) {
    const station=stations?.[name] ?? {};
    const province=provinceKey(station.province), city=cityKey(station.city);
    const candidates=choices.filter((choice)=>choice.province===province && [choice.name,choice.fullname].some((value)=>cityKey(value)===city));
    const exact=candidates.filter((choice)=>choice.fullname===station.city);
    const matches=exact.length ? exact : candidates;
    if (province && city && matches.length===1) matches[0].stations.push(name);
    else missing.push({id:`missing:${name}`,label:`${name}站 · 所属城市或边界待核`,stations:[name],missing:true});
  }
  return [...choices,...missing];
}

export function searchRegionCities(choices,query) {
  const key=normalizeQuery(query);
  return choices.filter((choice)=> (key || !choice.missing) &&
    (!key || normalizeQuery([choice.label,...choice.stations].join(' ')).includes(key)));
}

function showPicker({ parent, label, items, selection, onChange, onAdd, search }) {
  const controls = element('div', { class: 'admin-form' });
  const select = element('select', { 'aria-label': label });
  const editor = element('div');
  const isLongRouteList = items.length > 10 && (label === '运行车次' || label === '车次颜色');
  const summary = isLongRouteList ? element('summary', {}, '选择车次') : null;
  const dropdown = isLongRouteList ? element('details', {}, summary, select) : null;
  if (isLongRouteList) {
    select.size = 6;
    select.style.width = '100%';
  }
  const location = isLongRouteList ? element('div', {}, label, dropdown) : element('label', {}, label, select);
  if (search) {
    const filter = control('query', '检索', '', { type: 'search', attrs: { placeholder: search.placeholder } });
    filter.firstElementChild.addEventListener('input', (event) => populate(search.run(event.target.value)));
    controls.append(filter);
  }
  controls.append(location);
  parent.append(controls);
  if (onAdd) parent.append(element('div', { class: 'admin-actions' }, button('新增', () => {
    selection.value = null;
    select.value = '';
    if (summary) { summary.textContent = '新增车次'; dropdown.open = false; }
    onChange(editor, null);
  })));
  parent.append(editor);

  function populate(filtered) {
    const keep = filtered.some((item) => item.id === selection.value);
    if (!keep) selection.value = filtered[0]?.id ?? null;
    select.replaceChildren(...filtered.map(({ id, label: text }) => element('option', { value: id }, text)));
    if (!filtered.length) select.append(element('option', { value: '' }, '没有匹配的记录'));
    select.value = selection.value ?? '';
    if (summary) summary.textContent = select.selectedOptions[0]?.textContent || '没有匹配的记录';
    onChange(editor, selection.value);
  }

  select.addEventListener('change', () => {
    selection.value = select.value || null;
    if (summary) { summary.textContent = select.selectedOptions[0]?.textContent || '选择车次'; dropdown.open = false; }
    onChange(editor, selection.value);
  });
  populate(items);
}

export function bindAdmin({ onPublish = () => {}, notify = () => {}, defaultRouteColor = () => '#b64d31', getMode = () => 'high' } = {}) {
  const dialog = document.getElementById('admin-dialog');
  const root = document.getElementById('admin-content');
  const open = document.getElementById('admin-open');
  const close = document.getElementById('admin-close');
  if (!(dialog && root && open && close)) return;

  let mode = 'high';
  const endpoint = (path) => mode === 'conventional' ? path.replace('/api/', '/api/conventional/') : path;
  let admin = null;
  let snapshot = null;
  let activeTab = 'routes';
  let importPreview = null;
  let administrativeData;
  let statusLine = null;
  let busy = false;
  const selections = Object.fromEntries(TABS.map(([key]) => [key, { value: null }]));
  const timeLabel = (date) => {
    const milliseconds = Date.parse(date);
    return Number.isFinite(milliseconds) ? new Intl.DateTimeFormat('zh-CN', {
      dateStyle: 'short', timeStyle: 'short',
    }).format(milliseconds) : '';
  };

  const requestContext = () => ({ baseVersion: admin.version.id, revision: admin.revision ?? null });
  const newStatus = () => element('p', { class: 'admin-status', role: 'status', 'aria-live': 'polite' });

  function message(text, error = false) {
    if (!statusLine) return;
    statusLine.classList.toggle('error', error);
    statusLine.textContent = text;
  }

  async function run(action, progress = '', { login = false } = {}) {
    if (busy) return;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    message(progress);
    try {
      await action();
    } catch (error) {
      if (error.status === 401 && !login) {
        admin = null;
        snapshot = null;
        importPreview = null;
        renderLogin('请登录管理后台。');
      } else {
        message(error.message || '操作未完成，请稍后重试。', true);
      }
    } finally {
      root.removeAttribute('aria-busy');
      busy = false;
    }
  }

  async function load(next, messageAfter = '') {
    const effective = next.draft ?? await api(endpoint('/api/data'));
    if (effective.version && effective.version.id !== next.version.id) {
      throw new Error('发布版本已改变，请重新加载管理后台。');
    }
    admin = { ...next, role: next.role ?? admin?.role };
    snapshot = effective;
    render(messageAfter);
  }

  function reload() {
    return run(async () => load(await api(endpoint('/api/admin'))), '正在读取后台…');
  }

  function renderLogin(initial = '') {
    statusLine = newStatus();
    const form = formControls([
      control('password', '管理员密码', '', {
        type: 'password', wide: true, attrs: { required: true, autocomplete: 'current-password' },
      }),
    ], '登录', (fields) => run(async () => {
      await api('/api/login', { json: { password: String(fields.get('password') ?? '') } });
      await load(await api(endpoint('/api/admin')), '登录成功。');
    }, '正在登录…', { login: true }));
    root.replaceChildren(form, statusLine);
    message(initial);
    form.elements.password.focus();
  }

  function save(update, success, selection) {
    return run(async () => {
      const draft = structuredClone(Object.fromEntries(SNAPSHOT_FIELDS.map((field) => [field, snapshot[field]])));
      const chosen = update(draft);
      const next = await api(endpoint('/api/admin/commit'), { json: { ...requestContext(), draft } });
      if (selection) selection.value = chosen;
      importPreview = null;
      await load(next, success);
      try {
        if (await onPublish() === null) throw new Error('refresh');
        notify('修改已保存并同步。');
      } catch { message('修改已保存，请刷新页面重新读取前台数据。',true); }
    }, '正在保存并同步…');
  }

  function render(initial = '') {
    statusLine = newStatus();
    if (activeTab === 'credentials' && admin.role !== 'super') activeTab = 'routes';
    const tabs = element('div', { class: 'admin-tabs', role: 'group', 'aria-label': '后台管理项目' });
    for (const [key, label] of TABS) {
      if (key === 'credentials' && admin.role !== 'super') continue;
      const tab = button(label, () => {
        if (busy || activeTab === key) return;
        activeTab = key;
        render();
        document.getElementById(`admin-tab-${key}`)?.focus();
      });
      tab.id = `admin-tab-${key}`;
      tab.setAttribute('aria-pressed', String(activeTab === key));
      tabs.append(tab);
    }

    const header = element('div', { class: 'admin-actions' },
      element('span', { class: 'muted' }, `当前版本 · ${admin.version.label}`),
      element('span', { class: 'muted' }, admin.role === 'super' ? '超级管理员' : '管理员'),
      button('重新加载', reload),
      button('退出登录', () => run(async () => {
        await api('/api/logout', { json: {} });
        admin = null;
        snapshot = null;
        importPreview = null;
        renderLogin('已退出管理后台。');
      })),
    );
    const detail = element('div');
    root.replaceChildren(header, tabs, element('p', { class: 'admin-notice' },
      admin.draft ? '当前存在旧草稿；保存修改后将立即同步，原发布版本可在版本记录中恢复。' : '保存修改后立即同步，历史版本可随时恢复。'),
    detail, statusLine);
    ({ routes: renderRoutes, stations: renderStations, corridors: renderCorridors,
      regions: renderRegions, appearance: renderAppearance, import: renderImport,
      history: renderHistory, credentials: renderCredentials })[activeTab](detail);
    if (initial) message(initial);
  }

  function renderRoutes(parent) {
    const routes = snapshot.routes;
    const option = (route) => ({ id: route.id, label: `${route.code} · ${route.from} → ${route.to}` });
    const selection = selections.routes;
    showPicker({
      parent, label: '运行车次', items: routes.map(option), selection, onAdd: true,
      search: { placeholder: '车次编号、别名或站名', run: (query) => searchRoutes(routes, query).map(option) },
      onChange(editor, id) {
        const route = routes.find((entry) => entry.id === id) ?? {};
        const fields = [
          control('code', '运行车次', route.code, { attrs: { required: true } }),
          control('aliases', '其他完整检索编号（可选）', route.aliases?.join('、')),
          control('from', '始发站', route.from, { attrs: { required: true } }),
          control('to', '终到站', route.to, { attrs: { required: true } }),
          control('stops', '经停顺序（每行一个站名，含始发与终到）', route.stops?.join('\n'), {
            rows: 6, wide: true, attrs: { required: true },
          }),
          control('group', '资源组序号', route.group, { type: 'number', attrs: { min: 0, step: 1 } }),
          control('trainType', '车型', route.trainType),
          control('depart', '始发时间', route.depart, { attrs: { placeholder: '06:02' } }),
          control('arrive', '终到时间', route.arrive, { attrs: { placeholder: '08:33' } }),
          control('duration', '运行时间', route.duration, { attrs: { placeholder: '02:31' } }),
          control('arrivalDayOffset', '到达日偏移', route.arrivalDayOffset ?? 0, { type: 'number', attrs: { min: 0, step: 1 } }),
          control('km', '运行里程（公里）', route.km, { type: 'number', attrs: { min: 0, step: 'any' } }),
          control('passengers', '原表预估月客流（人次）', route.passengers, { type: 'number', attrs: { min: 0, step: 'any' } }),
          control('provinces', '资源组途经省份', route.provinces?.join('、')),
          control('cities', '资源组核心城市', route.cities?.join('、')),
          control('corridors', '原表核心线路', route.corridors?.join('、'), { wide: true }),
        ];
        const remove = route.id ? button('移除车次', () => {
          if (routes.length <= 1) {
            message('至少需要保留一条车次。', true);
            return;
          }
          if (!window.confirm(`移除 ${route.code} 并同步到前台？`)) return;
          save((draft) => {
            draft.routes = draft.routes.filter((entry) => entry.id !== route.id);
            if (draft.geo.appearance?.routeColors) delete draft.geo.appearance.routeColors[route.id];
            for (const feature of draft.geo.corridors?.features ?? []) {
              const linked = feature.properties?.routeIds;
              if (linked?.includes(route.id)) {
                feature.properties.routeIds = linked.filter((key) => key !== route.id);
                if (!feature.properties.routeIds.length) feature.properties.verified = false;
              }
            }
            reconcileRoutes(draft);
            updateGeoSummary(draft);
            return null;
          }, '车次已移除。', selection);
        }) : null;
        const saveForm = formControls(fields, '保存车次', (form) => save((draft) => {
          const code = get(form, 'code');
          const routeId = route.id || newId(normalizeQuery(code).replaceAll('/', '-'), draft.routes);
          const updated = {
            ...route,
            id: routeId, code, aliases: fullCodes(code, get(form, 'aliases')),
            stops: orderedStops(get(form, 'stops')),
            group: Number(get(form, 'group') || 0),
            arrivalDayOffset: Number(get(form, 'arrivalDayOffset') || 0),
            ...Object.fromEntries(['from','to','depart','arrive','duration','trainType'].map((key) => [key, get(form, key)])),
            ...Object.fromEntries(['km','passengers'].map((key) => [key, numberOrNull(get(form, key))])),
            ...Object.fromEntries(['provinces','cities','corridors'].map((key) => [key, words(get(form, key))])),
          };
          if (updated.stops.length < 2) throw new Error('请填写至少两个车站，并按列车实际方向排序。');
          refreshRouteEndpoints(updated);
          if (route.id) draft.routes = draft.routes.map((entry) => entry.id === route.id ? updated : entry);
          else draft.routes.push(updated);
          reconcileRoutes(draft);
          updateGeoSummary(draft);
          return updated.id;
        }, '车次已保存。', selection), remove);
        const note = route.issues?.length ? element('p', { class: 'admin-notice' }, route.issues.join(' ')) : null;
        editor.replaceChildren(...[note, saveForm].filter(Boolean));
      },
    });
  }

  function renderStations(parent) {
    const stations = snapshot.geo.stations;
    const entries = Object.entries(stations).sort(([a], [b]) => a.localeCompare(b, 'zh-CN'));
    const items = entries.map(([id, station]) => ({ id, label: station.name && station.name !== id ?
      `${id} · ${station.name}` : id }));
    const selection = selections.stations;
    showPicker({
      parent, label: '站点', items, selection, onAdd: true,
      search: { placeholder: '站名或所属城市', run: (query) => {
        const term = normalizeQuery(query);
        return items.filter(({ id, label }) =>
          normalizeQuery(`${label} ${stations[id].city ?? ''}`).includes(term))
          .sort((a, b) => Number(normalizeQuery(b.id) === term) - Number(normalizeQuery(a.id) === term));
      } },
      onChange(editor, id) {
        const station = id && Object.hasOwn(stations, id) ? stations[id] : {};
        const linkedRoutes = id ? snapshot.routes.filter((route) =>
          route.from === id || route.to === id || route.stops.includes(id)).length : 0;
        const notice = id ? element('p', { class: 'admin-notice' },
          `关联 ${linkedRoutes} 条车次。若修改站点键，会同步更新这些车次及铁路区段的引用。`) : null;
        const edit = formControls([
          control('key', '站点键（关联线路站序）', id, { attrs: { required: true } }),
          control('name', '显示名称', station.name ?? id),
          control('lon', '经度', station.lon, { type: 'number', attrs: { required: true, min: -180, max: 180, step: 'any' } }),
          control('lat', '纬度', station.lat, { type: 'number', attrs: { required: true, min: -90, max: 90, step: 'any' } }),
          control('city', '所属城市', station.city),
          control('province', '省级行政区', station.province),
          control('source', '定位来源', station.source, { wide: true }),
        ], '保存站点', (fields) => save((draft) => {
          const key = get(fields, 'key');
          if (!key || (key !== id && Object.hasOwn(draft.geo.stations, key))) throw new Error('站点键为空或已存在。');
          const updated = {
            ...station, name: get(fields, 'name') || key,
            lon: Number(get(fields, 'lon')), lat: Number(get(fields, 'lat')),
            city: get(fields, 'city'), province: get(fields, 'province'), source: get(fields, 'source'),
          };
          if (!pointIsValid([updated.lon, updated.lat])) throw new Error('请输入有效的经纬度。');
          const positionChanged = id && (station.lon !== updated.lon || station.lat !== updated.lat);
          if (positionChanged) {
            updated.fidelity = 'manual-station';
            delete updated.osmId;
          }
          if (id && key !== id) {
            delete draft.geo.stations[id];
            const aliases = Object.fromEntries(Object.entries(draft.geo.stationKeyAliases ?? {})
              .filter(([old]) => old !== key).map(([old, target]) => [old, target === id ? key : target]));
            draft.geo.stationKeyAliases = { ...aliases, [id]: key };
            for (const route of draft.routes) {
              if (route.from === id) route.from = key;
              if (route.to === id) route.to = key;
              route.stops = route.stops.map((name) => name === id ? key : name);
              refreshRouteEndpoints(route);
            }
            for (const item of draft.geo.summary?.stationAliases ?? []) {
              if (item.name === id) item.name = key;
            }
            reconcileRoutes(draft);
          }
          for (const feature of draft.geo.corridors?.features ?? []) {
            if (!id || !feature.properties) continue;
            if (key !== id && Array.isArray(feature.properties.verifiedStops)) {
              feature.properties.verifiedStops = feature.properties.verifiedStops.map((name) => name === id ? key : name);
            }
            for (const side of ['from', 'to']) {
              if (feature.properties[side] !== id) continue;
              feature.properties[side] = key;
              const points = feature.geometry?.coordinates ?? [];
              const point = side === 'from' ? points[0] : points.at(-1);
              if (positionChanged && (!pointIsValid(point) || !isMatchingPoint(point, updated))) {
                feature.properties.verified = false;
              }
            }
          }
          draft.geo.stations = { ...draft.geo.stations, [key]: updated };
          updateGeoSummary(draft);
          return key;
        }, '站点已保存。', selection));
        editor.replaceChildren(...[notice, edit].filter(Boolean));
      },
    });
  }

  function renderCorridors(parent) {
    const corridors = snapshot.geo.corridors?.features ?? [];
    const selection = selections.corridors;
    parent.append(element('p', { class: 'admin-notice' },
      '提供站间轨道的 LineString，坐标顺序为经度、纬度，方向从起点车站到终点车站。已核验的区段才会参与实线绘制。'));
    const listed = corridors.map((feature) => ({
      id: feature.id,
      label: `${feature.properties?.name || feature.properties?.names?.join('、') || '铁路区段'} · ${feature.properties?.from || '待补'} → ${feature.properties?.to || '待补'}`,
    }));
    showPicker({
      parent, label: '铁路区段', items: listed, selection, onAdd: true,
      search: { placeholder: '线路名称或两端车站', run: (query) =>
        listed.filter(({ label }) => normalizeQuery(label).includes(normalizeQuery(query))) },
      onChange(editor, id) {
        const feature = corridors.find((entry) => entry.id === id) ?? {};
        const properties = feature.properties ?? {};
        const remove = id ? button('移除区段', () => {
          if (!window.confirm('移除此铁路区段并同步到前台？')) return;
          save((draft) => {
            draft.geo.corridors.features = draft.geo.corridors.features.filter((entry) => entry.id !== id);
            updateGeoSummary(draft);
            return null;
          }, '区段已移除。', selection);
        }) : null;
        editor.replaceChildren(formControls([
          control('name', '区段名称', properties.name || properties.names?.join('、'), { attrs: { required: true } }),
          control('source', '轨迹来源', properties.source),
          control('from', '起点车站', properties.from, { attrs: { required: true } }),
          control('to', '终点车站', properties.to, { attrs: { required: true } }),
          control('routes', '适用车次（车次 ID 或唯一编号，可留空）', properties.routeIds?.join('、'), { wide: true }),
          control('geometry', 'LineString GeoJSON', feature.geometry ? JSON.stringify(feature.geometry) : '', {
            rows: 5, wide: true, attrs: { required: true },
          }),
          control('verified', '已核对资料来源和轨道走向', properties.verified, { type: 'checkbox', wide: true }),
        ], '保存区段', (fields) => save((draft) => {
          const geometry = parseGeometry(get(fields, 'geometry'), ['LineString']);
          if (geometry.coordinates.length < 2 || !geometry.coordinates.every(pointIsValid)) {
            throw new Error('LineString 须包含至少两个有效的经纬度坐标。');
          }
          const from = get(fields, 'from');
          const to = get(fields, 'to');
          if (from === to || !Object.hasOwn(draft.geo.stations, from) || !Object.hasOwn(draft.geo.stations, to)) {
            throw new Error('区段必须绑定两个不同且已登记的车站。');
          }
          const verified = fields.has('verified');
          const source = get(fields, 'source');
          if (verified && !source) throw new Error('标为已核验时请填写轨迹来源。');
          if (verified && (!isMatchingPoint(geometry.coordinates[0], draft.geo.stations[from]) ||
            !isMatchingPoint(geometry.coordinates.at(-1), draft.geo.stations[to]))) {
            throw new Error('几何起终点与所选车站相距较远，请核对站名、坐标及点位顺序。');
          }
          const routeIds = words(get(fields, 'routes')).map((code) => {
            const matchingId = draft.routes.find((entry) => entry.id === code);
            if (matchingId) return matchingId.id;
            const matchingCode = draft.routes.filter((entry) => normalizeQuery(entry.code) === normalizeQuery(code));
            if (matchingCode.length !== 1) throw new Error(`无法确定适用车次「${code}」；请使用该记录的唯一 ID。`);
            return matchingCode[0].id;
          });
          const collection = draft.geo.corridors ??= { type: 'FeatureCollection', features: [] };
          const updated = {
            type: 'Feature', id: id || newId('rail-edge', collection.features), geometry,
            properties: { ...properties, name: get(fields, 'name'), source, from, to, verified, routeIds },
          };
          if (id) collection.features = collection.features.map((item) => item.id === id ? updated : item);
          else collection.features.push(updated);
          updateGeoSummary(draft);
          return updated.id;
        }, '铁路区段已保存。', selection), remove));
      },
    });
  }

  function renderRegions(parent) {
    const regions = snapshot.geo.regions;
    const selection = selections.regions;
    parent.append(element('p', { class: 'admin-notice' }, '搜索城市或站点，选择城市后自动使用行政边界；保存后立即同步。'));
    showPicker({
      parent, label: '业务核心区域', items: regions.map(({ id, name }) => ({ id, label: name })), selection, onAdd: true,
      onChange(editor, id) {
        const region = regions.find((entry) => entry.id === id) ?? {};
        let selectedCenter=region.labelCenter;
        const remove = id ? button('移除区域', () => {
          if (!window.confirm(`移除「${region.name}」并同步到前台？`)) return;
          save((draft) => {
            draft.geo.regions = draft.geo.regions.filter((entry) => entry.id !== id);
            return null;
          }, '区域已移除。', selection);
        }) : null;
        const geometry=control('geometry','Polygon 或 MultiPolygon GeoJSON（高级编辑）',
          region.geometry ? JSON.stringify(region.geometry) : '', {rows:6,wide:true});
        const advanced=element('details',{class:'wide'},element('summary',{},'高级：编辑已有边界'),geometry);
        const form=formControls([
          control('name','区域名称',region.name,{attrs:{required:true}}),
          control('color','区域颜色',/^#[0-9a-f]{6}$/i.test(region.color) ? region.color : DEFAULT_COLOR,{type:'color'}),
          control('opacity','填充透明度（0–1）',region.opacity ?? .2,{type:'number',attrs:{min:0,max:1,step:.01,required:true}}),
          control('purpose','区域定义与口径',region.purpose),advanced,
        ],'保存核心区域',(fields)=>save((draft)=>{
          const changed={...region,id:id || newId('region',draft.geo.regions),name:get(fields,'name'),purpose:get(fields,'purpose'),
            color:get(fields,'color'),opacity:Number(get(fields,'opacity')),geometry:parseGeometry(get(fields,'geometry'),['Polygon','MultiPolygon']),
            ...(selectedCenter ? {labelCenter:selectedCenter} : {})};
          if (id) draft.geo.regions=draft.geo.regions.map((entry)=>entry.id===id ? changed : entry);
          else draft.geo.regions.push(changed);
          return changed.id;
        },'核心区域已保存。',selection),remove);
        const search=element('input',{type:'search',placeholder:'输入城市名或车站名', 'aria-label':'搜索城市或站点'});
        const list=element('select',{'aria-label':'选择城市行政区域',size:'6'});
        const hint=element('p',{class:'admin-notice'},'正在加载城市边界…');
        const picker=element('div',{class:'wide'},element('label',{},'搜索城市或站点',search),list,hint);
        editor.replaceChildren(picker,form);
        administrativeData ??= api('./data/administrative.json');
        administrativeData.then((data)=>{
          if (!editor.isConnected || !editor.contains(picker)) return;
          const choices=buildRegionCityChoices(data.cities?.features,snapshot.geo.stations,snapshot.routes);
          const refresh=()=>{
            const matches=searchRegionCities(choices,search.value);
            list.replaceChildren(...matches.map((choice)=>element('option',{value:choice.id,disabled:choice.missing},choice.label)));
            if (!matches.length) list.append(element('option',{value:'',disabled:true},'没有匹配的城市或站点'));
            list.selectedIndex=-1;
            hint.textContent=matches.some((choice)=>choice.missing) ? '部分站点所属城市或边界未核实，暂不可选择。' : '选择城市即可填入边界；可输入站点名查找所属城市。';
          };
          search.addEventListener('input',refresh);
          list.addEventListener('change',()=>{
            const choice=choices.find((item)=>item.id===list.value && !item.missing);
            if (!choice) return;
            geometry.querySelector('textarea').value=JSON.stringify(choice.geometry);
            if (!form.elements.name.value.trim() || !id) form.elements.name.value=choice.fullname;
            selectedCenter=choice.center;
            hint.textContent=`已选择 ${choice.label}；点击保存后同步。`;
          });
          refresh();
        }).catch(()=>{administrativeData=null;if(editor.isConnected && editor.contains(picker)) hint.textContent='城市边界加载失败，请重试；已有自定义边界仍可编辑。';});
      },
    });
  }

  function renderAppearance(parent) {
    const appearance = snapshot.geo.appearance ?? {};
    const edits = MAP_COLORS.map(([key, label, fallback]) =>
      control(key, label, colorOr(appearance[key], fallback), { type: 'color' }));
    const resetMap = button('恢复底图默认颜色', () => save((draft) => {
      for (const [key] of MAP_COLORS) delete draft.geo.appearance?.[key];
    }, '已恢复底图默认颜色。'));
    const mapForm = formControls(edits, '保存底图颜色', (fields) => save((draft) => {
      const style = draft.geo.appearance ??= {};
      for (const [key] of MAP_COLORS) style[key] = get(fields, key);
    }, '底图颜色已保存。'), resetMap);
    const routePanel = element('div');
    parent.append(element('p', { class: 'admin-notice' }, '分别调整底图和车次配色，保存后立即同步。'),
      mapForm, routePanel);

    const routes = snapshot.routes;
    const routeColors = appearance.routeColors ?? {};
    const selection = selections.appearance;
    const option = (route) => ({
      id: route.id, label: `${route.code} · ${route.from} → ${route.to}${Object.hasOwn(routeColors, route.id) ? ' · 已设颜色' : ''}`,
    });
    showPicker({
      parent: routePanel, label: '车次颜色', items: routes.map(option), selection,
      search: { placeholder: '车次编号、别名或站名', run: (query) => searchRoutes(routes, query).map(option) },
      onChange(editor, id) {
        if (!id) {
          editor.replaceChildren();
          return;
        }
        const configured = Object.hasOwn(routeColors, id);
        const color = colorOr(configured ? routeColors[id] : null, defaultRouteColor(id));
        const resetRoute = button('恢复车次默认颜色', () => save((draft) => {
          delete draft.geo.appearance.routeColors[id];
          return id;
        }, '已恢复车次默认颜色。', selection), { disabled: !configured });
        editor.replaceChildren(formControls([
          control('routeColor', '线路颜色', color, { type: 'color' }),
        ], '保存车次颜色', (fields) => save((draft) => {
          const style = draft.geo.appearance ??= {};
          style.routeColors = { ...style.routeColors, [id]: get(fields, 'routeColor') };
          return id;
        }, '车次颜色已保存。', selection), resetRoute));
      },
    });
  }

  function renderCredentials(parent) {
    if (admin.role !== 'super') return;
    const holder = element('div', {}, element('p', { class: 'muted' }, '正在读取管理员列表…'));
    parent.append(element('p', { class: 'admin-notice' }, '为普通管理员分配独立的登录密码。标签用来识别每个密码，移除后对应的登录权限立即失效。'), holder);
    void readCredentials();

    async function readCredentials() {
      try {
        const result = await api('/api/admin/credentials');
        if (holder.isConnected) fill(result.credentials);
      } catch (error) {
        if (!holder.isConnected) return;
        holder.replaceChildren(
          element('p', { class: 'error' }, error.message),
          button('重新读取管理员列表', readCredentials),
        );
      }
    }

    function fill(credentials) {
      const records = element('ul', { class: 'audit-list' }, ...credentials.map((credential) => {
        const ordinary = credential.role === 'admin';
        const details = [ordinary ? '普通管理员' : '超级管理员', timeLabel(credential.createdAt)].filter(Boolean).join(' · ');
        const label = element('div', {}, element('strong', {}, credential.label),
          element('p', { class: 'muted' }, details));
        const remove = button('移除此密码', () => {
          if (busy || !window.confirm(`移除「${credential.label}」的登录权限？`)) return;
          run(async () => {
            const result = await api('/api/admin/credentials/remove', { json: { id: credential.id } });
            if (holder.isConnected) fill(result.credentials);
            message('普通管理员密码已移除。');
          }, '正在移除登录权限…');
        });
        return element('li', {}, label, ordinary ? remove : null);
      }));
      const create = formControls([
        control('credentialLabel', '识别标签', '', { attrs: { required: true, maxlength: 80, autocomplete: 'off' } }),
        control('credentialPassword', '普通管理员密码', '', {
          type: 'password', attrs: { required: true, maxlength: 1024, autocomplete: 'new-password' },
        }),
      ], '添加普通管理员密码', (fields) => {
        if (busy) return;
        run(async () => {
          const label = get(fields, 'credentialLabel');
          const password = String(fields.get('credentialPassword') ?? '');
          create.elements.credentialPassword.value = '';
          if (!label || !password || new TextEncoder().encode(password).length > 1024) {
            throw new Error('请填写识别标签和有效的登录密码。');
          }
          const result = await api('/api/admin/credentials', { json: { label, password } });
          if (holder.isConnected) fill(result.credentials);
          message('普通管理员密码已添加。');
        }, '正在添加登录权限…');
      });
      holder.replaceChildren(records, create);
    }
  }

  function renderImport(parent) {
    if (mode === 'conventional') {
      parent.append(element('p', { class: 'admin-notice' }, '普铁表格格式与高铁不同，在线 Excel 导入暂不可用。请在车次、站点和铁路区段中手动维护，保存后立即同步。'));
      return;
    }
    const previewDetails = element('div');
    const form = formControls([
      control('workbook', '选择资源汇总表（.xlsx）', '', {
        type: 'file', wide: true, attrs: { accept: `.xlsx,${XLSX}`, required: true },
      }),
    ], '预览导入', (fields) => run(async () => {
      const file = fields.get('workbook');
      if (!file?.size || !/\.xlsx$/iu.test(file.name)) throw new Error('请选择一个 .xlsx 文件。');
      importPreview = null;
      previewDetails.replaceChildren();
      importPreview = await api('/api/admin/import', { file });
      fillPreview();
      message('已完成预览，请检查后应用。');
    }, '正在核对工作簿…'));

    function fillPreview() {
      if (!importPreview) return;
      const { summary, changes, issues, token, baseVersion } = importPreview;
      const count = element('p', { class: 'admin-notice' },
        `读取 ${summary.routeCount} 条车次，${summary.groupCount} 个资源组。新增 ${changes.added}，更新 ${changes.updated}，未变 ${changes.unchanged}，新表未包含 ${changes.missing}。`);
      const report = element('ul', { class: 'source-items' }, ...issues.slice(0, 40).map((entry) =>
        element('li', {}, `第 ${entry.row} 行 · ${entry.code} · ${entry.messages.join(' ')}`)));
      const apply = button('应用并同步车次', () => {
        if (!window.confirm('应用后会用本工作簿替换车次目录并立即同步，继续应用？')) return;
        run(async () => {
          const next = await api('/api/admin/import/apply', { json: { token, baseVersion } });
          importPreview = null;
          await load(next, '已应用导入并同步，请核对车次。');
          try {
            if (await onPublish() === null) throw new Error('refresh');
            notify('导入已同步。');
          } catch { message('导入已保存，请刷新页面重新读取前台数据。',true); }
        }, '正在应用并同步…');
      }, { primary: true });
      previewDetails.replaceChildren(count, report,
        ...(issues.length > 40 ? [element('p', { class: 'muted' }, `另有 ${issues.length - 40} 条核对提示。`)] : []),
        element('div', { class: 'admin-actions' }, apply));
    }

    parent.append(element('p', { class: 'admin-notice' },
      '预览会对比新增、更新和缺失车次。应用后立即同步车次，已保存的地理资料继续沿用。'),
    form, previewDetails);
    fillPreview();
  }

  function renderHistory(parent) {
    const publish = formControls([
      control('label', '发布说明（可选）', '', { wide: true, attrs: { maxlength: 120, placeholder: '例如：更新站序与河南核心区' } }),
    ], '发布草稿', (fields) => publishVersion('publish', { label: get(fields, 'label') }, '已发布，前台数据已更新。'));
    if (!admin.draft) {
      for (const control of publish.elements) control.disabled = true;
    }
    const history = element('ul', { class: 'audit-list' }, ...admin.history.map((version) => {
      const current = version.id === admin.version.id;
      return element('li', {},
        element('span', {}, `${version.label} · ${timeLabel(version.createdAt)}`),
        current ? element('span', { class: 'muted' }, '当前版本') : button('恢复此版本', () => {
          if (!window.confirm(`将「${version.label}」发布为当前版本？此操作会清除现有草稿。`)) return;
          publishVersion('rollback', { versionId: version.id }, '历史版本已恢复，前台数据已更新。');
        }),
      );
    }));
    parent.append(element('p', { class: 'admin-notice' }, '发布把当前草稿设为前台版本。恢复历史版本会生成一条新的发布记录。'),
      publish, history);
  }

  function publishVersion(action, values, success) {
    return run(async () => {
      const next = await api(endpoint(`/api/admin/${action}`), { json: { ...requestContext(), ...values } });
      importPreview = null;
      await load(next, success);
      try {
        await onPublish();
        notify(success);
      } catch {
        message('后台已更新。请刷新页面以重新读取前台数据。');
      }
    }, '正在更新发布版本…');
  }

  open.addEventListener('click', () => {
    if (dialog.open) return;
    mode = getMode() === 'conventional' ? 'conventional' : 'high';
    admin = null; snapshot = null; importPreview = null; activeTab = 'routes';
    Object.values(selections).forEach((selection) => { selection.value = null; });
    document.getElementById('admin-title').textContent = mode === 'high' ? '高铁数据后台' : '普铁数据后台';
    document.getElementById('admin-description').textContent = mode === 'high' ? '维护高铁车次、站点、区段与核心区域。' : '维护普铁车次、站点、区段与核心区域；在线 Excel 导入暂不可用。';
    dialog.showModal();
    statusLine = newStatus();
    root.replaceChildren(statusLine);
    reload();
  });
  close.addEventListener('click', () => dialog.close());
}
