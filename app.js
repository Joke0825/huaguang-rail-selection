import { coordinatesOf, groupRouteAreas, groupStats, matchesRouteArea, routeGeometry, searchRoutes, STATUS, uniqueRoutePoints } from './core.mjs';
import { RailMap } from './map.js';
import { bindAdmin } from './admin.js';
import { arrivalLabel, filterChoices, mergeGeography, restoreSelection, restoreCustomRegions } from './modes.mjs';
import { buildNetworkLayers, NETWORK_CORRIDORS } from './network-layers.mjs';

const $ = (id) => document.getElementById(id);
const nfmt = new Intl.NumberFormat('zh-CN');
const storedKey = 'huaguang-rail-workspace-v1';
const example = ['D3348','G3401','G2674-1'];
const colors = ['#b64d31','#286e71','#5c589a','#956417','#4e754f','#963e67','#3b619b','#9a5148'];
const icons = {
  search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  settings:'<path d="M12 8.4a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 1 0 0-7.2Z"/><path d="M20.2 13.4v-2.8l-2.4-.6-.5-1.2 1.3-2.1-2-2-2.1 1.3-1.2-.5-.6-2.4h-2.8l-.6 2.4-1.2.5L6 4.7l-2 2 1.3 2.1-.5 1.2-2.4.6v2.8l2.4.6.5 1.2L4 17.3l2 2 2.1-1.3 1.2.5.6 2.4h2.8l.6-2.4 1.2-.5 2.1 1.3 2-2-1.3-2.1.5-1.2z"/>',
  download:'<path d="M12 3v11m-4-4 4 4 4-4M5 16v4h14v-4"/>',
  expand:'<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  compass:'<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  minus:'<path d="M5 12h14"/>',
  target:'<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
  map:'<path d="m3 6 6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14m6-12v14"/>',
  play:'<path d="m8 5 12 7-12 7z" fill="currentColor" stroke="none"/>',
  pause:'<path d="M8 5v14m8-14v14" stroke-width="3"/>',
  rotate:'<path d="M5 9a7.8 7.8 0 1 1 1 9M5 4v5h5"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  check:'<path d="m5 12 4 4L19 6" stroke-width="2.6"/>',
  arrow:'<path d="M4 12h16m-6-5 6 5-6 5"/>',
};
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] ?? ''}</svg>`;
document.querySelectorAll('[data-icon]').forEach((element) => { element.innerHTML = icon(element.dataset.icon); });

function make(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value != null) element.textContent = String(value);
  return element;
}
function button(className, value, handler) {
  const result = make('button',className,value);
  result.type = 'button';
  if (handler) result.addEventListener('click',handler);
  return result;
}

function searchableSelect(select, label) {
  const wrapper = make('div','search-select');
  const input = make('input','search-select-input');
  const list = make('div','search-select-list');
  const listId = `${select.id}-list`;
  input.id = `${select.id}-search`;
  input.type = 'text'; input.autocomplete = 'off';
  input.setAttribute('role','combobox');
  input.setAttribute('aria-label',label);
  input.setAttribute('aria-autocomplete','list');
  input.setAttribute('aria-controls',listId);
  input.setAttribute('aria-expanded','false');
  list.id = listId; list.setAttribute('role','listbox'); list.hidden = true;
  select.before(wrapper); wrapper.append(select,input,list); select.hidden = true;
  let matches = [], active = -1;
  const sync = () => { input.value = select.selectedOptions[0]?.textContent ?? ''; };
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded','false'); input.removeAttribute('aria-activedescendant'); sync(); };
  const show = (query = '') => {
    matches = filterChoices([...select.options].map((option) => ({label:option.textContent,value:option.value})),query);
    active = -1;
    list.replaceChildren(...matches.map((choice,index) => {
      const item = make('div','search-select-option',choice.label);
      item.id = `${listId}-${index}`; item.setAttribute('role','option');
      item.setAttribute('aria-selected',String(choice.value === select.value));
      item.addEventListener('mousedown',(event) => event.preventDefault());
      item.addEventListener('click',() => choose(index));
      return item;
    }));
    if (!matches.length) list.append(make('div','search-select-empty','没有匹配结果'));
    list.hidden = false; input.setAttribute('aria-expanded','true');
  };
  const choose = (index) => {
    if (!matches[index]) return;
    select.value = matches[index].value;
    select.dispatchEvent(new Event('change',{bubbles:true}));
    close(); input.focus();
  };
  const move = (direction) => {
    if (!matches.length) return;
    active = Math.max(0,Math.min(matches.length-1,active+direction));
    for (const [index,item] of [...list.querySelectorAll('[role=option]')].entries()) item.classList.toggle('active',index === active);
    const item = document.getElementById(`${listId}-${active}`);
    if (item) { input.setAttribute('aria-activedescendant',item.id); item.scrollIntoView({block:'nearest'}); }
  };
  input.addEventListener('focus',() => { show(); input.select(); });
  input.addEventListener('click',() => { if (list.hidden) show(); });
  input.addEventListener('input',() => show(input.value));
  input.addEventListener('keydown',(event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); if (list.hidden) show(); move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter' && !list.hidden) {
      event.preventDefault(); choose(active < 0 ? 0 : active);
    } else if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault(); event.stopPropagation(); close();
    } else if (event.key === 'Tab') close();
  });
  select.addEventListener('change',sync);
  new MutationObserver(() => { if (list.hidden) sync(); }).observe(select,{childList:true,subtree:true});
  document.addEventListener('pointerdown',(event) => { if (!wrapper.contains(event.target) && !list.hidden) close(); });
  sync();
}

function readStored() {
  try { return JSON.parse(localStorage.getItem(storedKey) || '{}') ?? {}; } catch { return {}; }
}
const previous = readStored();
const modeState = {
  high:previous.modes?.high ?? {selected:previous.selected ?? example,focus:previous.focus ?? 'G3401'},
  conventional:previous.modes?.conventional ?? {selected:[],focus:null},
};
const state = {
  mode:'high', radiationCenter:'', radiationTargets:[], radiationVisible:false, radiationCircles:[], circleCenter:'', radiationRadius:250,
  data: null, selected: new Set(), focus: null, query:'', group:'', pickedOnly:false,
  customRegionIds:new Set(), customRegionColors:{}, customRegionDefaults:{}, economic:new Set(Array.isArray(previous.economic) ? previous.economic : []),
  networkCorridors:new Set(Array.isArray(previous.networkCorridors) ? previous.networkCorridors : []), networkBureaus:Boolean(previous.networkBureaus), networkData:null,
  boundary:previous.boundary === 'province' ? 'province' : 'city', province:'', city:'',
  frame:0, progress:0, playing:false, staticMode:false, models:new Map(), areas:new Map(), allAreas:new Map(),
};
const routeFor = (id) => state.data?.routes.find((route) => route.id === id);
const picked = () => [...state.selected].map(routeFor).filter(Boolean);
const isSelected = (id) => state.selected.has(id);
const defaultRouteColor = (id) => {
  if (example.includes(id)) return colors[example.indexOf(id)];
  const hash = [...id].reduce((sum,c) => ((sum*31)+c.charCodeAt(0)) >>> 0,0);
  return colors[3 + hash % (colors.length - 3)];
};
const routeColor = (id) => {
  const color = state.data?.geo.appearance?.routeColors?.[id];
  return /^#[0-9a-f]{6}$/i.test(color ?? '') ? color : defaultRouteColor(id);
};
const map = new RailMap($('rail-map'), {station:openStation, tracks:openTracks});
bindAdmin({onPublish:() => load(true), notify, defaultRouteColor, getMode:() => state.mode});

function notify(message) {
  const toast = $('toast');
  clearTimeout(notify.timer);
  toast.hidden = false; toast.textContent = message;
  notify.timer = setTimeout(() => { toast.hidden = true; }, 3200);
}
function save() {
  if (!state.data) return;
  modeState[state.mode] = {selected:[...state.selected],focus:state.focus,center:state.radiationCenter,targets:state.radiationTargets,visible:state.radiationVisible,circles:state.radiationCircles,circleCenter:state.circleCenter,radius:state.radiationRadius,customRegionIds:[...state.customRegionIds],customRegionColors:state.customRegionColors};
  try {
    localStorage.setItem(storedKey,JSON.stringify({modes:modeState,region:state.customRegionIds.size > 0,economic:[...state.economic],boundary:state.boundary,networkCorridors:[...state.networkCorridors],networkBureaus:state.networkBureaus}));
  } catch { /* browser settings may deny local persistence */ }
}

async function request(url) {
  const response = await fetch(url,{cache:'no-store'});
  if (!response.ok) { const error = new Error('无法读取数据 ' + response.status); error.status = response.status; throw error; }
  return response.json();
}

function mayFallbackToBundled(location, error) {
  const localHost = ['localhost','127.0.0.1','[::1]','::1'].includes(location.hostname);
  return (location.protocol !== 'https:' || localHost) && (!error.status || error.status === 404);
}

async function loadCatalog(request, mode, location) {
  try {
    const data=await request(mode === 'high' ? './api/data' : './api/conventional/data');
    return {data,staticMode:false};
  } catch (error) {
    if (!mayFallbackToBundled(location,error)) throw error;
    const [sheet,baseGeo]=await Promise.all([
      request(mode === 'high' ? './data/routes.json' : './data/conventional.json'),
      request('./data/geo.json').catch(() => ({})),
    ]);
    const geo=mode === 'high' ? baseGeo : mergeGeography(baseGeo,await request('./data/conventional-geo.json'));
    return {data:{...sheet,geo,version:{label:'随附交路表'}},staticMode:true};
  }
}

let areaData;
let loadingSerial = 0;
let hasLoaded = false;
let versionCheckRunning = false;
const orderAreas = new Intl.Collator('zh-Hans-CN');
const areaOrder = (left,right) => orderAreas.compare(left,right);

async function load(reload=false) {
  const serial = ++loadingSerial;
  const mode = state.mode;
  document.querySelectorAll('[data-rail-mode]').forEach((element) => { element.disabled = true; });
  try {
    const catalog=await loadCatalog(request,mode,window.location);
    const data=catalog.data;
    state.staticMode=catalog.staticMode;
    areaData ??= request('./data/administrative.json').catch(() => null);
    const area = await areaData;
    if (serial !== loadingSerial) return null;
    data.geo ??= {};
    const saved = modeState[mode];
    const restoredRegions = restoreCustomRegions(data.geo.regions ?? [],saved,previous.region);
    const originalRegions = restoredRegions.regions;
    state.customRegionIds = restoredRegions.ids;
    state.customRegionColors = restoredRegions.colors;
    state.customRegionDefaults = restoredRegions.defaults;
    data.geo = {
      ...data.geo, cities:area?.cities ?? data.geo.henanCities,
      regions:[...originalRegions,...(area?.regions ?? [])],
      sources:[...new Map([...(data.geo.sources ?? []),...(area?.sources ?? [])].map((item)=>[item.name,item])).values()],
    };
    state.customRegions = originalRegions;
    state.economicRegions = area?.regions ?? [];
    const economicIds = new Set(state.economicRegions.map((region) => region.id));
    state.economic = new Set([...state.economic].filter((id) => economicIds.has(id)));
    stopAnimation(true);
    state.models.clear();
    state.data = data;
    state.areas = new Map(data.routes.map((route) => [route.id,groupRouteAreas([route],data.geo.stations,{includeAliases:true})]));
    state.allAreas = groupRouteAreas(data.routes,data.geo.stations,{includeAliases:true});
    const selection = restoreSelection(saved,data.routes);
    state.selected = new Set(selection.selected);
    state.focus = selection.focus;
    state.radiationCenter = saved.center ?? '';
    state.circleCenter = saved.circleCenter ?? '';
    state.radiationTargets = Array.isArray(saved.targets) ? saved.targets : [];
    state.radiationVisible = Boolean(saved.visible);
    state.radiationRadius = Number.isFinite(saved.radius) ? Math.max(50,Math.min(1000,saved.radius)) : 250;
    state.radiationCircles = Array.isArray(saved.circles) ? saved.circles.filter((circle) => circle && typeof circle.center === 'string') :
      saved.circle && saved.center ? [{center:saved.center,visible:true,radiusKm:state.radiationRadius}] : [];
    $('boundary-level').value = state.boundary;
    $('dataset-label').textContent = mode === 'conventional' ? '普铁资源库' : '高铁资源库';
    $('page-title').textContent = mode === 'high' ? '高铁媒体选线' : '普铁媒体选线';
    $('example-combo').hidden = mode !== 'high';
    document.querySelectorAll('[data-rail-mode]').forEach((element) => element.setAttribute('aria-pressed',String(element.dataset.railMode === mode)));
    $('library-count').textContent = `${nfmt.format(data.routes.length)} 条车次`;
    populateGroups();
    populateAreaFilters();
    renderRegionChoices();
    map.setGeography(data.geo);
    state.networkData = buildNetworkLayers(area ?? {},data.geo);
    updateNetworkLayers(false);
    populateRadiationCities();
    updateCityRadiation(false);
    map.setBoundaryLevel(state.boundary);
    map.setRegions(visibleRegionIds());
    draw();
    if (!reload || mode !== 'high') map.fitCombo();
    hasLoaded = true;
    return data;
  } catch (error) {
    if (serial !== loadingSerial) return null;
    stopAnimation(true);
    state.models.clear();
    state.selected = new Set();
    state.focus = null;
    state.areas = new Map();
    state.allAreas = new Map();
    state.data = {routes:[],groups:[],geo:{stations:{},regions:[]}};
    map.setSelection([],new Map(),null,routeColor);
    map.setGeography(state.data.geo);
    map.setRegions([]);
    map.setCityRadiation('',[],false);
    map.setCityRadiationCircles([]);
    draw();
    state.data = null;
    $('route-list').replaceChildren(make('div','empty-note','车次数据加载失败，请重新载入页面。'));
    $('map-quality').textContent = '数据读取失败';
    $('library-count').textContent = '读取失败';
    notify(error.message);
    return null;
  } finally {
    if (serial === loadingSerial) document.querySelectorAll('[data-rail-mode]').forEach((element) => { element.disabled = false; });
  }
}

function updateNetworkLayers(persist=true) {
  const network = state.networkData;
  if (!network) return;
  map.setNetworkLayers({
    corridors:network.corridors.filter((line) => state.networkCorridors.has(line.corridorId)),
    bureaus:state.networkBureaus ? network.bureaus : [],
  });
  if (persist) save();
}

function renderNetworkControls() {
  const container = $('network-corridors');
  container.replaceChildren();
  for (const axis of ['纵','横']) {
    container.append(make('strong','network-axis',`八${axis}通道`));
    for (const corridor of NETWORK_CORRIDORS.filter((item) => item.axis === axis)) {
      const label = make('label','network-option');
      const checkbox = make('input'); checkbox.type = 'checkbox'; checkbox.checked = state.networkCorridors.has(corridor.id);
      checkbox.addEventListener('change',() => {
        if (checkbox.checked) state.networkCorridors.add(corridor.id); else state.networkCorridors.delete(corridor.id);
        updateNetworkLayers();
      });
      const swatch = make('span','network-swatch'); swatch.style.backgroundColor = corridor.color;
      label.append(checkbox,swatch,make('span','',corridor.name)); container.append(label);
    }
  }
  $('network-bureaus').checked = state.networkBureaus;
}

async function checkForCatalogUpdates() {
  if (versionCheckRunning || document.hidden || state.staticMode || !state.data?.version?.id || $('admin-dialog').open) return;
  versionCheckRunning = true;
  const mode = state.mode, current = state.data.version.id;
  try {
    const version = await request(mode === 'high' ? './api/version' : './api/conventional/version');
    if (state.mode === mode && state.data?.version?.id === current && version.id && version.id !== current && !$('admin-dialog').open) {
      save();
      await load(true);
      notify('线路数据已更新。');
    }
  } catch { /* A temporary network failure must not disturb the current map. */ }
  finally { versionCheckRunning = false; }
}

function populateGroups() {
  const select = $('group-filter');
  select.replaceChildren(new Option('全部资源组',''));
  for (const group of state.data?.groups ?? []) {
    const parts = (group.cities ?? []).slice(0,2).join('、');
    select.add(new Option([group.name || `资源组 ${group.id}`,parts].filter(Boolean).join(' · '),String(group.id)));
  }
  select.value = state.group;
}

function populateAreaFilters() {
  const provinceSelect = $('province-filter');
  const citySelect = $('city-filter');
  const provinces = [...state.allAreas.keys()].filter(Boolean).sort(areaOrder);
  if (state.province && !provinces.includes(state.province)) state.province = '';
  provinceSelect.replaceChildren(new Option('全部省份',''),...provinces.map((province)=>new Option(province,province)));
  provinceSelect.value = state.province;
  const cities = (state.province ? [...(state.allAreas.get(state.province) ?? [])] :
    [...new Set([...state.allAreas.values()].flatMap((names)=>[...names]))]).sort(areaOrder);
  if (state.city && !cities.includes(state.city)) state.city = '';
  citySelect.replaceChildren(new Option('全部城市',''),...cities.map((city)=>new Option(city,city)));
  citySelect.value = state.city;
}

function populateRadiationCities() {
  const cities = (state.data.geo.cities?.features ?? []).map(({properties:p}) => {
    const province = p?.provinceName || p?.province;
    const name = p?.fullname || p?.name;
    return province && name ? `${province}/${name}` : '';
  }).filter(Boolean).sort(areaOrder);
  const names = [...new Set(cities)];
  for (const id of ['radiation-center','radiation-target','circle-center']) {
    $(id).replaceChildren(new Option(id === 'radiation-target' ? '选择目标城市' : '选择中心城市',''), ...names.map((name) => new Option(name.replace('/',' · '),name)));
  }
  if (!names.includes(state.radiationCenter)) state.radiationCenter = '';
  if (!names.includes(state.circleCenter)) state.circleCenter = '';
  state.radiationTargets = state.radiationTargets.filter((name) => names.includes(name));
  $('radiation-center').value = state.radiationCenter;
  $('circle-center').value = state.circleCenter;
  $('city-radiation-visible').checked = state.radiationVisible;
  $('city-radiation-radius').value = state.radiationRadius;
  $('city-radiation-radius-value').textContent = `${state.radiationRadius} 公里`;
  state.radiationCircles = state.radiationCircles.filter((circle) => names.includes(circle.center));
  renderRadiationTargets();
  renderRadiationCircles();
}

function renderRadiationCircles() {
  const list = $('city-radiation-circles');
  list.replaceChildren(...state.radiationCircles.map((circle) => {
    const row = make('div','radiation-circle-item');
    const header = make('div','radiation-circle-header');
    const visibility = make('label','radiation-circle-label');
    const checkbox = make('input'); checkbox.type = 'checkbox'; checkbox.checked = circle.visible;
    checkbox.setAttribute('aria-label',`显示 ${circle.center.replace('/',' · ')} 辐射圈`);
    checkbox.addEventListener('change',() => { circle.visible = checkbox.checked; updateCityRadiation(); });
    visibility.append(checkbox,make('span','',circle.center.replace('/',' · ')));
    const remove = button('radiation-circle-remove','删除',() => {
      state.radiationCircles = state.radiationCircles.filter((entry) => entry !== circle);
      renderRadiationCircles(); updateCityRadiation();
    });
    remove.setAttribute('aria-label',`删除 ${circle.center.replace('/',' · ')} 辐射圈`);
    const color = make('input','radiation-circle-color');
    color.type = 'color'; color.value = /^#[0-9a-f]{6}$/i.test(circle.color ?? '') ? circle.color : '#3b78a2';
    color.setAttribute('aria-label',`${circle.center.replace('/',' · ')} 辐射圈颜色`);
    color.addEventListener('input',() => { circle.color = color.value; updateCityRadiation(); });
    header.append(visibility,color,remove);
    const radius = make('input'); radius.type = 'range'; radius.min = '50'; radius.max = '1000'; radius.step = '50';
    radius.value = circle.radiusKm || 250;
    radius.setAttribute('aria-label',`${circle.center.replace('/',' · ')} 辐射圈半径（公里）`);
    const caption = make('span','radiation-circle-radius',`${radius.value} 公里`);
    radius.addEventListener('input',() => { circle.radiusKm = Number(radius.value); caption.textContent = `${radius.value} 公里`; updateCityRadiation(); });
    row.append(header,radius,caption); return row;
  }));
}

function renderRadiationTargets() {
  const list = $('radiation-targets');
  list.replaceChildren(...state.radiationTargets.map((name) => {
    const remove = button('radiation-chip',`${name.replace('/',' · ')} ×`,() => {
      state.radiationTargets = state.radiationTargets.filter((target) => target !== name);
      renderRadiationTargets(); updateCityRadiation();
    });
    remove.setAttribute('aria-label',`移除目标城市 ${name}`);
    return remove;
  }));
  $('radiation-target-count').textContent = `${state.radiationTargets.length} 个目标城市`;
}

function updateCityRadiation(persist=true) {
  map.setCityRadiation(state.radiationCenter,state.radiationTargets,state.radiationVisible);
  map.setCityRadiationCircles(state.radiationCircles);
  if (persist) save();
}

function visibleRegionIds() {
  return new Set([...state.economic,...state.customRegionIds]);
}

function renderRegionChoices() {
  const options = $('economic-region-options');
  const regions = state.economicRegions ?? [];
  updateRegionCount();
  const items = document.createDocumentFragment();
  for (const region of regions) {
    const label = make('label');
    const field = make('input');
    field.type='checkbox';
    field.value=region.id;
    field.checked=state.economic.has(region.id);
    field.setAttribute('data-economic-region','');
    const chip = make('span','region-color');
    chip.style.setProperty('--chip-color',region.color ?? '#78985f');
    label.title=region.purpose ?? '';
    label.append(field,chip,make('span','',region.name));
    items.append(label);
  }
  options.replaceChildren(items);
  const customOptions = $('custom-region-options');
  const custom = state.customRegions ?? [];
  if (!custom.length) { customOptions.replaceChildren(make('p','muted region-note','暂无自定义区域，可在数据后台添加。')); return; }
  customOptions.replaceChildren(...custom.map((region) => {
    const row = make('div','custom-region-row');
    const label = make('label','custom-region-label');
    const check = make('input'); check.type='checkbox'; check.checked=state.customRegionIds.has(region.id);
    check.setAttribute('aria-label',`显示 ${region.name}`);
    check.addEventListener('change',() => {
      if (check.checked) state.customRegionIds.add(region.id); else state.customRegionIds.delete(region.id);
      updateRegions();
    });
    label.append(check,make('span','',region.name));
    const color = make('input','custom-region-color'); color.type='color';
    color.value = state.customRegionColors[region.id] ?? state.customRegionDefaults[region.id];
    color.setAttribute('aria-label',`${region.name} 颜色`);
    color.addEventListener('input',() => { state.customRegionColors[region.id]=color.value; region.color=color.value; updateRegions(); });
    const reset = button('custom-region-reset','恢复',() => {
      delete state.customRegionColors[region.id]; region.color=state.customRegionDefaults[region.id]; color.value=region.color; updateRegions();
    });
    reset.setAttribute('aria-label',`恢复 ${region.name} 默认颜色`);
    row.append(label,color,reset); return row;
  }));
}

function updateRegionCount() {
  $('region-number').textContent = `${state.economic.size + state.customRegionIds.size}/${(state.economicRegions?.length ?? 0) + (state.customRegions?.length ?? 0)}`;
}

function updateRegions() {
  updateRegionCount();
  map.setRegions(visibleRegionIds());
  if (state.data) drawMap(false);
  save();
}

function getResults() {
  const routes = (state.data?.routes ?? []).filter((route) => (!state.group || String(route.group) === state.group) &&
    (!state.pickedOnly || isSelected(route.id)) && matchesRouteArea(state.areas.get(route.id),state.province,state.city));
  return searchRoutes(routes,state.query);
}

function drawList(focusId) {
  const list = $('route-list');
  const results = getResults();
  const scroll = list.scrollTop;
  $('picked-number').textContent = state.selected.size;
  $('match-count').textContent = `${nfmt.format(results.length)} 条`;
  $('tab-all').setAttribute('aria-pressed',String(!state.pickedOnly));
  $('tab-picked').setAttribute('aria-pressed',String(state.pickedOnly));
  $('clear-combo').disabled = !state.selected.size;
  if (!results.length) {
    list.replaceChildren(make('p','empty-note',state.query ? '没有找到匹配车次。可试试完整车次、斜杠别名或车站名。' : '当前筛选内没有车次。'));
    return;
  }
  const nodes = document.createDocumentFragment();
  for (const route of results) {
    const item = make('div');
    item.setAttribute('role','listitem');
    const row = button('route-row','',() => toggle(route.id,true));
    row.dataset.routeId = route.id;
    row.style.setProperty('--route-color',routeColor(route.id));
    row.setAttribute('aria-pressed',String(isSelected(route.id)));
    row.setAttribute('aria-label',`${route.code} ${route.from}至${route.to}${route.endpointConflict ? '，站序待核' : ''}`);
    const check = make('span','checkbox');
    check.innerHTML = icon(isSelected(route.id) ? 'check' : '');
    check.setAttribute('aria-hidden','true');
    const text = make('span');
    text.append(make('strong','route-code',route.code),make('span','route-stops',`${route.from} → ${route.to}`));
    const time = make('span','route-time',route.depart || '—');
    row.append(check,text,time);
    item.append(row);
    nodes.append(item);
  }
  list.replaceChildren(nodes);
  list.scrollTop = scroll;
  if (focusId) Array.from(list.querySelectorAll('.route-row')).find((row) => row.dataset.routeId === focusId)?.focus({preventScroll:true});
}

function modelFor(route) {
  if (!state.models.has(route.id)) state.models.set(route.id,routeGeometry(route,state.data.geo));
  return state.models.get(route.id);
}

function drawMetrics() {
  const stats = groupStats(picked(),state.data.geo);
  const missingCities = new Set(picked().flatMap((route) => route.stops ?? [])
    .filter((name) => !state.data.geo.stations?.[name]?.city)).size;
  const provinceCount = [...groupRouteAreas(picked(),state.data.geo.stations).keys()].filter(Boolean).length;
  const values = [['车次',stats.routes],['经停站',stats.stations],['省份',provinceCount],['城市',stats.cities]];
  $('metrics').replaceChildren(...values.map(([label,value]) => {
    const item = make('div','metric');
    item.append(make('b','',nfmt.format(value)),make('span','metric-label',label));
    if (label === '经停城市' && missingCities) item.title = `${missingCities} 个站点的所属城市待补`;
    return item;
  }));
  $('selection-note').textContent = stats.routes ? '按站点与城市去重' : '尚未选线';
}

function focusRoute(id, zoom=false) {
  if (!isSelected(id)) return;
  if (state.focus !== id) {
    state.focus = id;
    drawDetails();
    drawMap();
    save();
  }
  if (zoom) {
    const route = routeFor(id);
    map.fit(uniqueRoutePoints([route],state.data.geo));
  }
}

function drawDetails() {
  drawMetrics();
  const combo = $('combo-list');
  const detail = $('detail-body');
  combo.replaceChildren(...picked().map((route) => {
    const item = make('div','combo-row');
    item.setAttribute('role','listitem');
    item.style.setProperty('--route-color',routeColor(route.id));
    const focus = button('combo-focus','',() => focusRoute(route.id,true));
    focus.title = `聚焦 ${route.code}`;
    focus.setAttribute('aria-pressed',String(state.focus === route.id));
    focus.append(make('span','route-code',route.code),make('span','route-stops',`${route.from} → ${route.to}`));
    const remove = button('combo-remove','',() => toggle(route.id));
    remove.innerHTML = icon('close');
    remove.setAttribute('aria-label',`移除 ${route.code}`);
    item.append(make('span','combo-dot'),focus,remove);
    return item;
  }));
  const route = routeFor(state.focus);
  if (!route) {
    detail.replaceChildren(make('p','empty-note','在车次资源中勾选一趟或多趟车，查看经停站序与运行方向。'));
    return;
  }
  const model = modelFor(route);
  const status = STATUS[model.status];
  const label = make('div','detail-route-heading');
  const badge = make('span',`status ${status.tone}`,status.label);
  badge.title = status.description;
  label.append(make('strong','',route.code),badge);
  const endpoints = make('div','details-ends');
  const from = make('div');
  const to = make('div');
  from.append(make('strong','',route.from),make('time','',route.depart || '—'));
  to.append(make('strong','',route.to),make('time','',arrivalLabel(route.arrivalDayOffset)+(route.arrive || '—')));
  const arrow = make('span'); arrow.innerHTML = icon('arrow');
  endpoints.append(from,arrow,to);
  const areas = [...groupRouteAreas(picked(),state.data.geo.stations)].sort((a,b)=>areaOrder(a[0],b[0]));
  const reach = make('details','cities-list');
  const breakdown = make('ul','area-breakdown');
  for (const [province,cities] of areas) {
    const item = make('li');
    item.append(make('strong','',province || '待核'),make('span','',[...cities].join('、') || '城市待核'));
    breakdown.append(item);
  }
  reach.append(make('summary','','查看组合经停省市'),breakdown);
  const facts = [route.km != null ? `${nfmt.format(route.km)} km` : '',route.duration ? `耗时 ${route.duration}` : '',
    route.trainType || ''].filter(Boolean).join(' · ');
  const notes = [...(route.issues ?? [])];
  if (model.missing.length) notes.push('待补坐标　'+model.missing.join('、'));
  const list = make('ol','stop-sequence');
  list.style.setProperty('--route-color',routeColor(route.id));
  for (const [index,name] of (route.stops ?? []).entries()) {
    const li = make('li');
    const stop = button('','',() => {
      map.locate(name);
      setView('map');
      openStation(name);
    });
    stop.disabled = !coordinatesOf(state.data.geo.stations?.[name]);
    const station = state.data.geo.stations?.[name];
    const stopLabel = !index ? '首站' : index === route.stops.length - 1 ? '末站' : '';
    stop.append(make('span','',name), make('small','',stop.disabled ? '坐标待补' :
      station?.reviewRequired || station?.matchNote?.includes('待复核') ? '站名待核' : stopLabel));
    li.append(stop);
    list.append(li);
  }
  detail.replaceChildren(label,endpoints,make('p','detail-facts',facts),
    ...notes.map((text) => make('p','detail-warning',text)),reach,
    make('h3','stops-title',`源表站序 · ${route.stops.length} 站`),list);
  detail.scrollTop = 0;
}

function legendItem(kind,text,color) {
  const item = make('span','legend-item');
  const swatch = make('i',`legend-swatch ${kind}`);
  if (color) swatch.style.setProperty('--route-color',color);
  item.append(swatch, make('span','',text));
  return item;
}

function drawMap(updateSelection=true) {
  const all = picked();
  const byId = new Map(all.map((route) => [route.id,modelFor(route)]));
  if (updateSelection) map.setSelection(all,byId,state.focus,routeColor);
  const kinds = [...byId.values()].flatMap((model) => model.segments.map((segment) => segment.kind));
  const hasVerified = kinds.includes('verified');
  const hasSchematic = kinds.includes('schematic');
  const hasMapped = kinds.includes('mapped');
  const legend = $('map-legend');
  const selectedRegionIds = visibleRegionIds();
  const activeRegions = (state.data.geo.regions ?? []).filter((region)=>selectedRegionIds.has(region.id));
  const visible = all.length > 7 ? all.filter((route) => route.id === state.focus) : all;
  legend.replaceChildren(
    ...visible.map((route) => {
      const model = byId.get(route.id);
      return legendItem(model.status === 'verified' ? '' : model.status === 'mapped' ? 'mapped' : 'dashed',route.code,routeColor(route.id));
    }),
    ...(all.length>7 ? [make('span','legend-item',`另有 ${all.length-1} 趟`)] : []),
    ...(hasVerified ? [legendItem('','实线 · 已核对线路走向')] : []),
    ...(hasMapped ? [legendItem('mapped','长虚线 · 铁路走向参考')] : []),
    ...(hasSchematic ? [legendItem('dashed','虚线 · 站序示意')] : []),
    ...(kinds.length ? [legendItem('station','经停站')] : []),
    ...(activeRegions.length <= 2 ? activeRegions.map((region) => legendItem('region',region.shortName || region.name,region.color)) :
      [legendItem('region',`${activeRegions.length} 个辐射图层`)]),
  );
  const ready = map.motions.length > 0 && map.motions.length <= 16;
  $('play').disabled = !ready;
  $('replay').disabled = !ready;
  $('progress').disabled = !ready;
  $('play-caption').textContent = ready ? (map.motions.every((motion) => motion.verified) ? '线路演示 · 速度已缩放' :
    '按经停顺序点亮 · 线路演示') : map.motions.length > 16 ? '请选择最多 16 趟进行播放' : '勾选具备完整站序的车次后播放';
  $('map-quality').textContent = hasSchematic ? '含站序示意' : hasMapped ? '铁路走向参考' : hasVerified ? '含已核对走向' : 'SVG 底图';
  const type = state.mode === 'high' ? '高铁' : '普铁';
  $('map-subtitle').textContent = all.length ? `${all.length} 趟车次 · ${type}站点与运行方向` : `${type}站点与运行方向`;
  const message = $('map-message');
  message.hidden = kinds.length > 0;
  message.textContent = all.length ? '所选车次的可绘制区段待核，详情可查看原表站序。' : '勾选车次，查看线路和经停站点。';
}

function draw() {
  if (!state.data) return;
  drawList();
  drawDetails();
  drawMap();
}

function toggle(id,restoreFocus=false) {
  if (!routeFor(id)) return;
  stopAnimation(true);
  if (isSelected(id)) {
    state.selected.delete(id);
    if (state.focus === id) state.focus = state.selected.values().next().value ?? null;
  } else {
    state.selected.add(id);
    state.focus = id;
  }
  drawList(restoreFocus ? id : '');
  drawDetails();
  drawMap();
  if (state.selected.size) map.fitCombo();
  save();
}

function useCombo(ids) {
  stopAnimation(true);
  state.selected = new Set(ids.filter((id) => routeFor(id)));
  state.focus = isSelected('G3401') ? 'G3401' : state.selected.values().next().value ?? null;
  draw();
  map.fitCombo();
  save();
}

function openStation(name) {
  if (!state.data) return;
  const geoStation = state.data.geo.stations?.[name];
  const modal = $('station-dialog');
  const content = $('station-content');
  $('station-title').textContent = name;
  const related = picked().flatMap((route) => {
    const index = (route.stops ?? []).indexOf(name);
    return index >= 0 ? [`${route.code} · 第 ${index+1} 站`] : [];
  });
  const place = [...new Set([geoStation?.province,geoStation?.city,geoStation?.district].filter(Boolean))].join(' · ');
  content.replaceChildren(make('p','',place || '所属城市待核'),
    ...(coordinatesOf(geoStation) ? [make('p','muted',`经度 ${geoStation.lon.toFixed(5)}，纬度 ${geoStation.lat.toFixed(5)}`)] : []),
    ...(geoStation?.matchNote ? [make('p','detail-warning',geoStation.matchNote)] : []),
    ...(related.length ? [make('ul','source-items')] : []));
  if (related.length) content.querySelector('ul').append(...related.map((item) => make('li','',item)));
  if (!modal.open) modal.showModal();
}

function openTracks(ids,endpoints) {
  if (ids.length === 1) {
    focusRoute(ids[0]);
    if (innerWidth <= 900) setView('detail');
    return;
  }
  const content = $('station-content');
  $('station-title').textContent = `共用区段 · ${endpoints}`;
  content.replaceChildren(make('p','muted',`此区段共有 ${ids.length} 趟所选车次。`));
  const controls = make('div','admin-actions');
  for (const id of ids) {
    const route = routeFor(id);
    if (route) controls.append(button('button',route.code,() => {
      focusRoute(id,true);
      $('station-dialog').close();
    }));
  }
  content.append(controls);
  $('station-dialog').showModal();
}

function setView(view) {
  $('workspace').dataset.view = view;
  for (const element of document.querySelectorAll('.mobile-tabs [data-view]')) {
    element.setAttribute('aria-pressed',String(element.dataset.view === view));
  }
}

const demonstrationMs = 12000;
function renderProgress(value) {
  state.progress = value;
  $('progress').value = 100*value;
  map.paintProgress(value);
}
function stopAnimation(reset=false) {
  cancelAnimationFrame(state.frame);
  state.playing = false;
  $('play').setAttribute('aria-pressed','false');
  $('play').querySelector('[data-icon]').innerHTML = icon('play');
  $('play-label').textContent = '播放线路';
  if (reset) renderProgress(0);
}
function startAnimation(reset=false) {
  if ($('play').disabled) return;
  if (state.playing && !reset) { stopAnimation(); return; }
  if (reset || state.progress >= 1) renderProgress(0);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    renderProgress(1);
    notify('已按系统偏好显示终到站，可拖动进度查看站序。');
    return;
  }
  cancelAnimationFrame(state.frame);
  let start;
  const offset = state.progress;
  state.playing = true;
  $('play').setAttribute('aria-pressed','true');
  $('play').querySelector('[data-icon]').innerHTML = icon('pause');
  $('play-label').textContent = '暂停演示';
  const step = (now) => {
    if (!state.playing) return;
    start ??= now;
    const next = Math.min(1,offset+(now-start)/demonstrationMs);
    renderProgress(next);
    if (next < 1) state.frame = requestAnimationFrame(step);
    else stopAnimation();
  };
  state.frame = requestAnimationFrame(step);
}

document.querySelectorAll('[data-rail-mode]').forEach((control) => control.addEventListener('click',() => {
  if (state.mode === control.dataset.railMode) return;
  save();
  state.mode = control.dataset.railMode;
  document.querySelectorAll('[data-rail-mode]').forEach((element) => element.setAttribute('aria-pressed',String(element === control)));
  state.group = ''; state.query = ''; state.province = ''; state.city = ''; state.pickedOnly = false;
  $('route-search').value = '';
  $('route-list').replaceChildren(make('div','empty-note','正在读取车次数据…'));
  load();
}));

$('route-search').addEventListener('input',(event) => { state.query = event.target.value; $('route-list').scrollTop = 0; drawList(); });
$('route-search').addEventListener('keydown',(event) => {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    $('route-list').querySelector('.route-row')?.focus();
  }
  if (event.key === 'Enter') {
    const first = getResults()[0];
    if (first) toggle(first.id);
  }
});
$('route-list').addEventListener('keydown',(event) => {
  if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
  const current = event.target.closest('.route-row');
  if (!current) return;
  event.preventDefault();
  const neighbour = event.key === 'ArrowDown' ? current.parentElement.nextElementSibling : current.parentElement.previousElementSibling;
  (neighbour?.firstElementChild ?? $('route-search')).focus();
});
document.addEventListener('keydown',(event) => {
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !/INPUT|SELECT|TEXTAREA/.test(event.target.tagName) &&
    !document.querySelector('dialog[open]')) {
    event.preventDefault();
    setView('list');
    $('route-search').focus();
  }
});
$('tab-all').addEventListener('click',() => { state.pickedOnly=false; drawList(); });
$('tab-picked').addEventListener('click',() => { state.pickedOnly=true; drawList(); });
$('group-filter').addEventListener('change',(event) => { state.group=event.target.value; drawList(); });
$('clear-combo').addEventListener('click',() => useCombo([]));
$('example-combo').addEventListener('click',() => useCombo(example));
$('radiation-center').addEventListener('change',(event) => {
  state.radiationCenter = event.target.value;
  state.radiationTargets = state.radiationTargets.filter((name) => name !== state.radiationCenter);
  renderRadiationTargets(); updateCityRadiation();
});
$('radiation-add').addEventListener('click',() => {
  const name = $('radiation-target').value;
  if (!name || name === state.radiationCenter || state.radiationTargets.includes(name)) return;
  state.radiationTargets.push(name);
  $('radiation-target').value = '';
  $('radiation-target').dispatchEvent(new Event('change'));
  renderRadiationTargets(); updateCityRadiation();
});
$('city-radiation-visible').addEventListener('change',(event) => {
  state.radiationVisible = event.target.checked;
  updateCityRadiation();
});
$('circle-center').addEventListener('change',(event) => { state.circleCenter = event.target.value; save(); });
$('city-radiation-add').addEventListener('click',() => {
  if (!state.circleCenter) { notify('请先选择圆圈中心城市。'); return; }
  if (state.radiationCircles.some((circle) => circle.center === state.circleCenter)) {
    notify('该城市已添加辐射圈，可在列表中调整。'); return;
  }
  state.radiationCircles.push({center:state.circleCenter,visible:true,radiusKm:state.radiationRadius,color:'#3b78a2'});
  renderRadiationCircles(); updateCityRadiation();
});
$('city-radiation-radius').addEventListener('input',(event) => {
  state.radiationRadius = Number(event.target.value);
  $('city-radiation-radius-value').textContent = `${state.radiationRadius} 公里`;
  updateCityRadiation();
});
$('boundary-level').addEventListener('change',(event) => {
  state.boundary = event.target.value;
  map.setBoundaryLevel(state.boundary);
  save();
});
$('network-bureaus').addEventListener('change',(event) => { state.networkBureaus = event.target.checked; updateNetworkLayers(); });
$('network-clear').addEventListener('click',() => { state.networkCorridors.clear(); state.networkBureaus = false; renderNetworkControls(); updateNetworkLayers(); });
$('economic-region-options').addEventListener('change',(event)=>{
  const field = event.target.closest('[data-economic-region]');
  if (!field) return;
  if (field.checked) state.economic.add(field.value);
  else state.economic.delete(field.value);
  updateRegions();
});
$('region-clear').addEventListener('click',()=>{
  state.economic.clear();
  state.customRegionIds.clear();
  renderRegionChoices();
  updateRegions();
});
document.addEventListener('click',(event)=>{
  const controls = $('region-controls');
  if (controls.open && !controls.contains(event.target)) controls.open=false;
});
$('province-filter').addEventListener('change',(event)=>{
  state.province=event.target.value;
  state.city='';
  populateAreaFilters();
  drawList();
});
$('city-filter').addEventListener('change',(event)=>{
  state.city=event.target.value;
  drawList();
});
$('zoom-in').addEventListener('click',() => map.zoom(1.2));
$('zoom-out').addEventListener('click',() => map.zoom(.83));
$('map-reset').addEventListener('click',() => map.fit());
$('fit-combo').addEventListener('click',() => map.fitCombo());
$('play').addEventListener('click',() => startAnimation());
$('replay').addEventListener('click',() => startAnimation(true));
$('progress').addEventListener('input',(event) => { stopAnimation(); renderProgress(Number(event.target.value)/100); });
$('station-close').addEventListener('click',() => $('station-dialog').close());
document.querySelectorAll('.mobile-tabs [data-view]').forEach((element) => element.addEventListener('click',() => setView(element.dataset.view)));
const workspace = $('workspace');
let presentationClean = true;
function setPresentation(active, fallback=false) {
  workspace.classList.toggle('presentation',active);
  workspace.classList.toggle('fallback',active && fallback);
  workspace.classList.toggle('presentation-clean',active && presentationClean);
  document.body.classList.toggle('presentation-open',active);
  $('presentation-toolbar').hidden = !active;
  $('presentation-toggle').textContent = presentationClean ? '显示工具' : '隐藏工具';
  $('presentation-toggle').setAttribute('aria-pressed',String(!presentationClean));
}
async function endPresentation() {
  if (document.fullscreenElement === workspace) {
    try { await document.exitFullscreen(); } catch { /* Browser may already have exited on Escape. */ }
  }
  setPresentation(false);
}
$('fullscreen').addEventListener('click',async () => {
  setView('map');
  presentationClean = true;
  try {
    if (!workspace.requestFullscreen) throw new Error('Fullscreen unavailable');
    await workspace.requestFullscreen();
  } catch {
    setPresentation(true,true);
  }
});
$('presentation-toggle').addEventListener('click',() => {
  presentationClean = !presentationClean;
  setPresentation(true,workspace.classList.contains('fallback'));
});
$('exit-presentation').addEventListener('click',endPresentation);
document.addEventListener('fullscreenchange',() => setPresentation(document.fullscreenElement === workspace));
document.addEventListener('keydown',(event) => {
  if (event.key === 'Escape' && workspace.classList.contains('presentation') && !document.querySelector('dialog[open]')) {
    endPresentation();
  }
});
function downloadImage(blob,name) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href=href;
  a.download=name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href),5000);
}

$('export-route-png').addEventListener('click',async () => {
  if (!state.data) return;
  if (!picked().length) { notify('请先选择要导出的车次。'); return; }
  const control = $('export-route-png');
  control.disabled = true;
  try {
    const png = await map.exportRoutePNG(state.data.geo.appearance?.stationText);
    if (!png) { notify('所选车次暂无可导出的线路。'); return; }
    downloadImage(png,`华广世纪_${state.mode === 'high' ? '高铁' : '普铁'}_线路与站名_透明底4K.png`);
    notify('已导出线路透明 PNG。');
  } catch { notify('线路 PNG 导出失败，请重试。'); }
  finally { control.disabled = false; }
});

$('export-png').addEventListener('click',async () => {
  if (!state.data) return;
  const button = $('export-png');
  button.disabled=true;
  try {
    const png = await map.exportLinesPNG(state.data.geo.appearance?.stationText);
    if (!png) { notify('地图数据尚未准备好，无法导出。'); return; }
    downloadImage(png,`华广世纪_${state.mode === 'high' ? '高铁' : '普铁'}_地图线路_透明底4K.png`);
    notify('已导出透明底 PNG。');
  } catch {
    notify('PNG 导出失败，请重试。');
  } finally {
    button.disabled=false;
  }
});

$('export-svg').addEventListener('click',() => {
  if (!state.data) return;
  const legend = [...$('map-legend').querySelectorAll('.legend-item')].map((item) => item.textContent).join(' · ');
  const data = map.exportSVG(legend,'© OpenStreetMap contributors');
  downloadImage(new Blob([data],{type:'image/svg+xml;charset=utf-8'}),`华广世纪-${state.mode === 'high' ? '高铁' : '普铁'}选线.svg`);
  notify('已导出当前地图的 SVG。');
});
for (const [id,label] of [['group-filter','搜索资源组'],['province-filter','搜索经停省份'],
  ['city-filter','搜索经停城市'],['radiation-center','搜索方向中心城市'],['radiation-target','搜索目标城市'],['circle-center','搜索圆圈中心城市']]) {
  searchableSelect($(id),label);
}
renderNetworkControls();
setInterval(checkForCatalogUpdates,5000);
document.addEventListener('visibilitychange',checkForCatalogUpdates);
window.addEventListener('focus',checkForCatalogUpdates);
load();
