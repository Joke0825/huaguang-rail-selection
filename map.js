import { cityKey, coordinatesOf, project, provinceKey, uniqueRoutePoints } from './core.mjs';

const namespace = 'http://www.w3.org/2000/svg';
const exportAttribution = '<text x="1908" y="1065" text-anchor="end" font-family="sans-serif" font-size="14" fill="#374c42" paint-order="stroke" stroke="#fff" stroke-width="3">© OpenStreetMap contributors</text>';
function svgElement(tag, attributes = {}, content) {
  const element = document.createElementNS(namespace, tag);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
  if (content) element.textContent = content;
  return element;
}

const pointString = (point) => point.map((value) => value.toFixed(2)).join(',');
const linePath = (line) => line.length ? `M${line.map((point) => pointString(project(point))).join('L')}` : '';
const polygonPath = (polygon) => polygon.map((ring) => linePath(ring) + 'Z').join('');

function featurePath(geometry) {
  if (!geometry) return '';
  switch (geometry.type) {
    case 'Polygon': return polygonPath(geometry.coordinates);
    case 'MultiPolygon': return geometry.coordinates.map(polygonPath).join('');
    case 'LineString': return linePath(geometry.coordinates);
    case 'MultiLineString': return geometry.coordinates.map(linePath).join('');
    case 'GeometryCollection': return geometry.geometries.map(featurePath).join('');
    default: return '';
  }
}

const provinceCenters = {
  北京:[116.37,40.12], 天津:[117.45,39.05], 河北:[115.15,38.24], 山西:[112.06,37.10],
  内蒙古:[112.1,42.05], 辽宁:[122.2,41.23], 吉林:[126.4,43.5], 黑龙江:[128.4,47.3],
  上海:[121.53,31.0], 江苏:[119.45,33.27], 浙江:[120.28,29.15], 安徽:[116.7,32.05],
  福建:[118.1,26.05], 江西:[115.65,27.35], 山东:[118.0,36.39], 河南:[113.1,33.7],
  湖北:[112.0,30.86], 湖南:[111.6,27.57], 广东:[113.5,23.44], 广西:[108.65,23.55],
  海南:[109.75,19.2], 重庆:[107.56,29.86], 四川:[102.38,30.92], 贵州:[106.6,26.6],
  云南:[101.78,24.35], 西藏:[88.8,31.4], 陕西:[108.7,34.98], 甘肃:[101.45,38.07],
  青海:[96.63,36.25], 宁夏:[106.05,37.25], 新疆:[85.4,41.8], 台湾:[120.91,23.72],
};

function extent(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return {minX, minY, maxX, maxY};
}

function featureName(feature) {
  return String(feature.properties?.name ?? feature.properties?.NAME ?? '')
    .replace(/维吾尔自治区|回族自治区|壮族自治区|特别行政区|自治区|省$|市$/gu, '');
}

export function showCityLabel(name, province) {
  const city=provinceKey(name), parent=provinceKey(province);
  return city !== parent || !['北京','天津','上海','重庆'].includes(city);
}

function middleArrow(points) {
  const lengths = points.slice(1).map((point,index) => Math.hypot(point[0]-points[index][0],point[1]-points[index][1]));
  const total = lengths.reduce((sum,length) => sum+length,0);
  let left = total/2;
  for (let index=0; index<lengths.length; index+=1) {
    const length = lengths[index];
    if (length > 0 && left <= length) {
      const first = points[index];
      const next = points[index+1];
      const ratio = left/length;
      return {total, angle:Math.atan2(next[1]-first[1],next[0]-first[0])*180/Math.PI,
        center:[first[0]+(next[0]-first[0])*ratio,first[1]+(next[1]-first[1])*ratio]};
    }
    left -= length;
  }
  return null;
}

const mapBounds = [[73,39],[86,22],[106,18],[126,18],[135,48],[122,54],[105,53],[85,48]];

function boxOverlap(a,b) {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

export class RailMap {
  constructor(root, hooks) {
    this.root = root;
    this.hooks = hooks;
    this.size = { w: 600, h: 560 };
    this.view = { x: 450, y: 325, scale: 1 };
    this.viewFit = null;
    this.geo = {};
    this.routes = [];
    this.models = new Map();
    this.focus = null;
    this.visibleRegions = new Set();
    this.boundaryLevel = 'city';
    this.progress = 0;
    this.arrows = [];
    this.cityRadiation = {center:'', targets:[], visible:false};
    this.cityRadiationCircles = [];
    this.networkLayers = {corridors:[],bureaus:[]};
    this.motions = [];
    this.hoverStation = '';
    this.groups = Object.fromEntries(['world','shape','cities','region','labels','cityLabels','regionLabels','track','arrow','node','motion'].map((key) => {
      const ids = {world:'map-world', labels:'province-labels', cityLabels:'city-labels', regionLabels:'region-labels'};
      return [key, this.root.querySelector('#' + (ids[key] ?? key + '-layer'))];
    }));
    this.networkLayer = svgElement('g',{'id':'network-reference-layer','pointer-events':'none'});
    this.groups.track.before(this.networkLayer);
    this.radiationCircleLayer = svgElement('g',{'id':'city-radiation-circle-layer','pointer-events':'none'});
    this.groups.cities.after(this.radiationCircleLayer);
    this.radiationLayer = svgElement('g',{'id':'city-radiation-layer','pointer-events':'none'});
    this.groups.arrow.after(this.radiationLayer);
    this.bind();
    this.observer = new ResizeObserver(([entry]) => {
      const {width, height} = entry.contentRect;
      if (width < 8 || height < 8) return;
      this.size = {w:width, h:height};
      root.setAttribute('viewBox', `0 0 ${width} ${height}`);
      if (this.viewFit) this.fit(this.viewFit);
      else this.paintView();
    });
    this.observer.observe(root);
  }

  bind() {
    const {root} = this;
    root.addEventListener('wheel', (event) => {
      event.preventDefault();
      const bounds = root.getBoundingClientRect();
      this.zoom(event.deltaY > 0 ? .83 : 1.2, [event.clientX-bounds.left,event.clientY-bounds.top]);
    }, {passive:false});
    const pointers = new Map();
    let drag = null;
    const distances = () => {
      const [a,b] = pointers.values();
      return Math.hypot(a[0]-b[0],a[1]-b[1]);
    };
    root.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('[data-map-action]')) return;
      root.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, [event.clientX,event.clientY]);
      if (pointers.size === 1) drag = {id:event.pointerId, x:event.clientX, y:event.clientY};
      root.classList.add('dragging');
    });
    root.addEventListener('pointermove', (event) => {
      if (!pointers.has(event.pointerId)) return;
      this.viewFit = null;
      if (pointers.size === 2) {
        const before = distances();
        pointers.set(event.pointerId,[event.clientX,event.clientY]);
        const [a,b] = pointers.values();
        const box = root.getBoundingClientRect();
        if (before > 0) this.zoom(distances()/before, [(a[0]+b[0])/2-box.left,(a[1]+b[1])/2-box.top]);
        return;
      }
      pointers.set(event.pointerId,[event.clientX,event.clientY]);
      if (!drag || drag.id !== event.pointerId) return;
      this.view.x -= (event.clientX-drag.x)/this.view.scale;
      this.view.y -= (event.clientY-drag.y)/this.view.scale;
      drag.x = event.clientX; drag.y = event.clientY;
      this.queueDraw();
    });
    for (const type of ['pointerup','pointercancel','lostpointercapture']) root.addEventListener(type,(event) => {
      if (!pointers.delete(event.pointerId)) return;
      const first = pointers.entries().next().value;
      drag = first ? {id:first[0],x:first[1][0],y:first[1][1]} : null;
      if (!pointers.size) root.classList.remove('dragging');
    });
    root.addEventListener('click', (event) => {
      const target = event.target.closest('[data-map-action]');
      if (target?.dataset.mapAction === 'station') this.hooks.station(target.dataset.station);
      if (target?.dataset.mapAction === 'track') this.hooks.tracks(JSON.parse(target.dataset.routeIds), target.dataset.endpoints);
    });
    root.addEventListener('keydown', (event) => {
      const target = event.target.closest('[data-map-action]');
      if (target && ['Enter',' '].includes(event.key)) {
        event.preventDefault();
        target.dispatchEvent(new MouseEvent('click', {bubbles:true}));
      }
    });
  }

  queueDraw() {
    if (this.queuedFrame) return;
    this.queuedFrame = requestAnimationFrame(() => {
      this.queuedFrame = 0;
      this.paintView();
    });
  }

  setGeography(geo) {
    this.geo = geo;
    const shape = document.createDocumentFragment();
    const labels = document.createDocumentFragment();
    const features = geo.provinces?.features ?? [];
    features.forEach((feature,index) => {
      const d = featurePath(feature.geometry);
      if (d) shape.append(svgElement('path',{d, class:`province-shape ${index % 4 === 0 ? 'land-alt' : ''}`,'fill-rule':'evenodd'}));
      const name = featureName(feature);
      const center = provinceCenters[name];
      if (center) {
        const [x,y] = project(center);
        labels.append(svgElement('text',{x,y,class:'province-label'},name));
      }
    });
    this.groups.shape.replaceChildren(shape);
    this.groups.labels.replaceChildren(labels);
    const borders = document.createDocumentFragment();
    const cities = document.createDocumentFragment();
    this.cityLabels = [];
    for (const feature of geo.cities?.features ?? []) {
      const d = featurePath(feature.geometry);
      if (d) borders.append(svgElement('path',{d,class:'city-boundary','fill-rule':'evenodd'}));
      const {labelCenter,fullname,name,provinceName,province} = feature.properties ?? {};
      if (coordinatesOf({lon:labelCenter?.[0],lat:labelCenter?.[1]}) && name && showCityLabel(name,provinceName ?? province)) {
        const point = project(labelCenter);
        const [x,y] = point;
        const label = svgElement('text',{x,y,class:'city-label','data-city':fullname || name},name);
        cities.append(label);
        this.cityLabels.push({point,label,key:JSON.stringify([provinceKey(provinceName ?? province),fullname || name]),name});
      }
    }
    this.groups.cities.replaceChildren(borders);
    this.groups.cityLabels.replaceChildren(cities);
    const appearance = geo.appearance ?? {};
    for (const [key, cssName] of Object.entries({
      background:'water',land:'land',landAlternate:'land-alt',provinceBorder:'province-border',
      cityBorder:'city-border',stationText:'station-text',
    })) {
      const color = appearance[key];
      if (isHexColor(color)) this.root.style.setProperty('--map-'+cssName,color);
      else this.root.style.removeProperty('--map-'+cssName);
    }
    this.paintRegions();
    this.paintNetwork();
    this.paintView();
  }

  setNetworkLayers(layers = {}) {
    this.networkLayers = normalizeNetworkLayers(layers);
    this.paintNetwork();
  }

  paintNetwork() {
    const nodes=[];
    for (const [kind,items] of Object.entries(this.networkLayers)) for (const item of items) {
      if (!item.visible) continue;
      if (item.coordinates.length >= 2) nodes.push(svgElement('path',{d:linePath(item.coordinates),fill:'none',stroke:item.color,
        'stroke-opacity':.58,'stroke-width':kind==='bureaus' ? 1.2 : 1.5,
        'stroke-dasharray':kind==='bureaus' ? '3 5' : '8 5','vector-effect':'non-scaling-stroke',
        'data-network-line':item.id}));
      if (item.labelPoint && item.name && item.showLabel) {
        const [x,y]=project(item.labelPoint);
        nodes.push(svgElement('text',{x,y,fill:item.color,'fill-opacity':.9,'text-anchor':'middle',
          'paint-order':'stroke',stroke:'#fff','stroke-width':2,'vector-effect':'non-scaling-stroke',
          'data-network-label':item.id},item.name));
      }
    }
    this.networkLayer.replaceChildren(...nodes);
    for (const label of this.networkLayer.querySelectorAll('text')) label.style.fontSize = (10/this.view.scale)+'px';
  }

  setCityRadiation(center, targets, visible) {
    this.cityRadiation = {center, targets: Array.isArray(targets) ? targets : [], visible: Boolean(visible)};
    this.paintRadiation();
  }

  setCityRadiationCircle(center, visible, radiusKm=250) {
    this.setCityRadiationCircles([{center, visible, radiusKm}]);
  }

  setCityRadiationCircles(circles) {
    this.cityRadiationCircles = Array.isArray(circles) ? circles.filter(Boolean).map(({center, visible, radiusKm, color}) => ({center, visible:Boolean(visible), radiusKm, color:isHexColor(color) ? color : '#3b78a2'})) : [];
    this.paintRadiation();
  }

  paintRadiation() {
    const circles = this.cityRadiationCircles.flatMap((config) => {
      const circle=radiationCircle(this.geo,config);
      const color = isHexColor(config.color) ? config.color : '#3b78a2';
      return circle ? [svgElement('circle',{
        cx:circle.center[0],cy:circle.center[1],r:circle.radius,fill:color,'fill-opacity':.10,
        stroke:color,'stroke-opacity':.7,'stroke-width':1.7,'stroke-dasharray':'8 5',
        'vector-effect':'non-scaling-stroke',
      })] : [];
    });
    this.radiationCircleLayer.replaceChildren(...circles);
    const pairs = radiationPairs(this.geo, this.cityRadiation);
    const elements = pairs.flatMap(({from,to}) => {
      const arrow = radiationGeometry(this.screen(project(from)),this.screen(project(to)));
      if (!arrow) return [];
      return [svgElement('path',{d:arrow.path,fill:'none',stroke:'#245f8d','stroke-opacity':.82,
        'stroke-width':2.2,'stroke-linecap':'round','stroke-dasharray':'8 5'}),
        svgElement('polygon',{points:arrow.head.map(pointString).join(' '),fill:'#245f8d','fill-opacity':.88})];
    });
    this.radiationLayer.replaceChildren(...elements);
  }

  setBoundaryLevel(level) {
    this.boundaryLevel = level === 'city' ? 'city' : 'province';
    this.paintView();
  }

  setRegions(ids) {
    this.visibleRegions = new Set(ids);
    this.paintRegions();
  }

  paintRegions() {
    const shapes = document.createDocumentFragment();
    const labels = document.createDocumentFragment();
    for (const region of this.geo.regions ?? []) {
      if (!this.visibleRegions.has(region.id)) continue;
      const geometry = region.geometry?.type === 'Feature' ? region.geometry.geometry : region.geometry;
      const d = featurePath(geometry);
      if (!d) continue;
      const color = isHexColor(region.color) ? region.color : '#78985f';
      const path = svgElement('path', {
        d, fill:color, 'fill-opacity':region.opacity ?? .18, stroke:color, 'data-region':region.id,
        'fill-rule':'evenodd',class:'geo-region',
      });
      path.append(svgElement('title',{},region.name));
      shapes.append(path);
      if (coordinatesOf({lon:region.labelCenter?.[0],lat:region.labelCenter?.[1]})) {
        const [x,y] = project(region.labelCenter);
        labels.append(svgElement('text',{x,y,class:'region-label',fill:color},region.shortName || region.name));
      }
    }
    this.groups.region.replaceChildren(shapes);
    this.groups.regionLabels.replaceChildren(labels);
    this.scalePlaceLabels();
  }

  scalePlaceLabels() {
    const scale = this.view.scale;
    this.root.setAttribute('data-boundary-level',this.boundaryLevel);
    if (this.boundaryLevel === 'city') this.groups.cities.removeAttribute('display');
    else this.groups.cities.setAttribute('display','none');
    for (const label of this.groups.labels.children) label.style.fontSize = Math.min(17,13/scale) + 'px';
    for (const label of this.groups.regionLabels.children) label.style.fontSize = Math.min(18,12/scale) + 'px';
    for (const label of this.networkLayer?.querySelectorAll('text') ?? []) label.style.fontSize = (10/scale)+'px';
    if (!this.cityLabels || this.boundaryLevel !== 'city') {
      this.groups.cityLabels.setAttribute('display','none');
      return;
    }
    this.groups.cityLabels.removeAttribute('display');
    for (const {label,key} of this.cityLabels) {
      if (this.routeCities?.has(key)) label.removeAttribute('display');
      else label.setAttribute('display','none');
      label.style.fontSize = (8/scale)+'px';
    }
  }

  setSelection(routes, models, focus, colorFor) {
    this.routes = routes;
    this.models = models;
    this.focus = focus;
    this.colorFor = colorFor;
    this.routeCities = routeCityIds(this.geo,routes);
    const indexed = new Map();
    for (const route of routes) {
      const model = models.get(route.id);
      for (const segment of model.segments) {
        const key = JSON.stringify([segment.kind,[segment.from,segment.to].sort(),
          (segment.from <= segment.to ? segment.coordinates : [...segment.coordinates].reverse()).map(pointString)]);
        const entry = indexed.get(key) ?? { ...segment, routeIds:new Set() };
        entry.routeIds.add(route.id);
        indexed.set(key,entry);
      }
    }
    const trackElements = document.createDocumentFragment();
    const arrows = [];
    const ordered = [...indexed.values()].sort((a,b) => Number(a.routeIds.has(focus))-Number(b.routeIds.has(focus)));
    for (const entry of ordered) {
      const chosenId = entry.routeIds.has(focus) ? focus : entry.routeIds.values().next().value;
      const color = colorFor(chosenId);
      const d = linePath(entry.coordinates);
      const opacity = focus && chosenId !== focus ? .72 : 1;
      trackElements.append(
        svgElement('path',{d,class:`track-casing ${entry.kind}`}),
        svgElement('path',{d,class:`track-line ${entry.kind}`,stroke:color,opacity}),
        svgElement('path',{
          d,class:'track-hit','data-map-action':'track','data-route-ids':JSON.stringify([...entry.routeIds]),
          'data-endpoints':`${entry.from} · ${entry.to}`,
        }),
      );
      if (routes.length <= 8) {
        const matching = models.get(chosenId)?.segments.find((candidate) =>
          (candidate.from === entry.from && candidate.to === entry.to) ||
          (candidate.from === entry.to && candidate.to === entry.from));
        const points = (matching?.from === entry.to ? [...entry.coordinates].reverse() : entry.coordinates).map(project);
        const arrow = middleArrow(points);
        if (arrow) arrows.push({...arrow,color,opacity});
      }
    }
    this.arrows = arrows;
    this.groups.track.replaceChildren(trackElements);
    this.motions = routes.map((route) => {
      const model = models.get(route.id);
      const verified = model.status === 'verified';
      const list = verified ? model.segments.flatMap((segment) => segment.coordinates.map(project)) :
        ['mapped','schematic'].includes(model.status) ? route.stops.map((name) => coordinatesOf(this.geo.stations?.[name])).filter(Boolean).map(project) : [];
      const points = list.filter((point,index) => !index || pointString(point) !== pointString(list[index-1]));
      const total = points.reduce((sum,p,index) => index ? sum+Math.hypot(p[0]-points[index-1][0],p[1]-points[index-1][1]) : 0,0);
      return {id:route.id, verified, points, total};
    }).filter((route) => route.points.length > 1);
    this.paintView();
  }

  fit(points = mapBounds) {
    this.viewFit = points.length ? points : mapBounds;
    const world = this.viewFit.map(project);
    const {minX,minY,maxX,maxY} = extent(world);
    const {w,h} = this.size;
    const scale = Math.min((w - 70) / Math.max(46,maxX-minX),(h - 120) / Math.max(46,maxY-minY));
    const fittedScale = Math.max(.2,Math.min(4.2,scale));
    this.view = {x:(minX+maxX)/2,y:(minY+maxY)/2+20/fittedScale,scale:fittedScale};
    this.paintView();
  }

  fitCombo() {
    this.fit(uniqueRoutePoints(this.routes, this.geo));
  }

  zoom(factor, at=[this.size.w/2,this.size.h/2]) {
    this.viewFit = null;
    const before = this.view.scale;
    const after = Math.max(.2,Math.min(12,before*factor));
    const dx = at[0]-this.size.w/2, dy = at[1]-this.size.h/2;
    this.view.x += dx/before-dx/after;
    this.view.y += dy/before-dy/after;
    this.view.scale = after;
    this.queueDraw();
  }

  screen([x,y]) {
    return [(x-this.view.x)*this.view.scale+this.size.w/2,(y-this.view.y)*this.view.scale+this.size.h/2];
  }

  paintView() {
    const {x,y,scale} = this.view;
    this.groups.world.setAttribute('transform',`translate(${this.size.w/2} ${this.size.h/2}) scale(${scale}) translate(${-x} ${-y})`);
    this.groups.arrow.replaceChildren(...this.arrows.flatMap(({center,total,angle,color,opacity}) => {
      if (total*scale < 40) return [];
      const [arrowX,arrowY] = this.screen(center);
      return [svgElement('path',{d:'M -5 -3.6 L 4.6 0 L -5 3.6 Z',class:'direction-arrow',fill:color,opacity,
        transform:`translate(${arrowX} ${arrowY}) rotate(${angle})`})];
    }));
    this.paintRadiation();
    this.paintStations();
    this.scalePlaceLabels();
    this.paintProgress(this.progress);
  }

  paintStations() {
    const byName = new Map();
    const routeHubs = new Set(['郑州东', ...(this.geo.hubs ?? [])]);
    for (const route of this.routes) for (const [index,name] of (route.stops ?? []).entries()) {
      const coords = coordinatesOf(this.geo.stations?.[name]);
      if (!coords) continue;
      const station = byName.get(name) ?? {name,coords,routeId:route.id,priority:0, count:0};
      station.count += 1;
      const priority = (name === this.hoverStation ? 100 : 0) + (routeHubs.has(name) ? 55 : 0)
        + (!index || index === route.stops.length-1 ? 22 : 0) + (route.id === this.focus ? 9 : 0);
      if (priority >= station.priority) Object.assign(station,{priority,routeId:route.id});
      byName.set(name,station);
    }
    const stations = [...byName.values()].sort((a,b) => b.priority-a.priority);
    const boxes = [];
    const stationNodes = [];
    const {w,h} = this.size;
    for (const {name,coords,routeId,priority,count} of stations) {
      const [x,y] = this.screen(project(coords));
      if (x < -14 || x > w+14 || y < -14 || y > h+14) continue;
      const hub = routeHubs.has(name);
      const displayName = this.geo.stations?.[name]?.name || name;
      const isEnd = priority >= 22;
      const color = this.colorFor(routeId);
      const radius = hub ? 5.8 : isEnd ? 4.5 : 3;
      const group = svgElement('g',{class:`station-node ${hub ? 'hub' : ''}`,transform:`translate(${x} ${y})`,
        'data-map-action':'station','data-station':name,'aria-label':name,
        ...(isEnd ? {role:'button',tabindex:'0'} : {})});
      group.append(svgElement('circle',{r:Math.max(8,radius+3),'data-hit':''}));
      if (hub) group.append(svgElement('circle',{r:9.2,fill:'#fbf4e8',stroke:color,'stroke-width':1.3}));
      group.append(svgElement('circle',{r:radius,fill:isEnd ? color : '#fffdf4',stroke:isEnd ? '#fffdf4' : color,'stroke-width':1.6}));
      group.append(svgElement('title',{},count > 1 ? `${displayName} · ${count} 趟已选车次` : displayName));
      if (isEnd || priority >= 9 || this.view.scale > 2.3) {
        const width = (hub ? 14 : 12.1)*displayName.length;
        const options = [[10,-7,'start'],[-10,-7,'end'],[10,16,'start'],[-10,16,'end']];
        const positions = options.map(([dx,dy,anchor]) => {
          const left = x+dx-(anchor === 'end' ? width : 0);
          return {dx,dy,anchor,box:[left-2,y+dy-13,left+width+2,y+dy+3]};
        });
        const found = positions.find(({box}) => box[0] > 5 && box[1] > 40 && box[2] < w-9 && box[3] < h-50 &&
          !boxes.some((existing) => boxOverlap(box,existing)));
        if (found) {
          boxes.push(found.box);
          group.append(svgElement('text',{x:found.dx,y:found.dy,'text-anchor':found.anchor},displayName));
        }
      }
      stationNodes.push(group);
    }
    this.stationLabelBoxes = boxes;
    this.groups.node.replaceChildren(...stationNodes.reverse());
  }

  locate(name) {
    const coords = coordinatesOf(this.geo.stations?.[name]);
    if (!coords) return;
    const [x,y] = project(coords);
    this.hoverStation = name;
    this.viewFit = null;
    this.view = {x,y,scale:Math.max(this.view.scale,1.1)};
    this.paintView();
  }

  paintProgress(value) {
    this.progress = value;
    if (value <= 0 || this.motions.length > 16) {
      this.groups.motion.replaceChildren();
      return;
    }
    const marks = this.motions.map(({id,verified,points,total}) => {
      let target = points[Math.min(points.length-1,Math.floor(value*points.length))];
      if (verified) {
        let left = total*value;
        for (let i=1;i<points.length;i+=1) {
          const [a,b] = [points[i-1],points[i]];
          const length = Math.hypot(b[0]-a[0],b[1]-a[1]);
          if (left <= length || i === points.length-1) {
            const t = length ? Math.min(1,left/length) : 0;
            target = [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
            break;
          }
          left -= length;
        }
      }
      const [cx,cy] = this.screen(target);
      return svgElement('circle',{cx,cy,r:verified ? 6 : 8,fill:verified ? this.colorFor(id) : 'none',
        stroke:verified ? '#fff' : this.colorFor(id),'stroke-width':verified ? 2.3 : 2.5,'pointer-events':'none'});
    });
    this.groups.motion.replaceChildren(...marks);
  }

  async exportLinesPNG(textColor) {
    const svg = buildMapArtwork(this.geo, this.routes, this.models, this.colorFor, this.cityRadiation, textColor, this.cityRadiationCircles, this.networkLayers, this.visibleRegions);
    return rasterizePNG(svg);
  }

  async exportRoutePNG(textColor) {
    return rasterizePNG(buildRouteOverlay(this.routes, this.models, this.geo.stations, this.colorFor, textColor));
  }


  exportSVG(legend, attribution) {
    const image = this.root.cloneNode(true);
    image.setAttribute('width',this.size.w);
    image.setAttribute('height',this.size.h + 33);
    image.setAttribute('viewBox',`0 0 ${this.size.w} ${this.size.h+33}`);
    const css = [...document.styleSheets].flatMap((sheet) => {
      try { return [...sheet.cssRules].map((rule) => rule.cssText); } catch { return []; }
    }).join('\n');
    image.prepend(svgElement('style',{},css));
    const background = image.querySelector('.map-water');
    const grid = image.querySelector('rect[fill="url(#grid)"]');
    for (const rect of [background,grid]) rect?.setAttribute('height',this.size.h);
    image.append(svgElement('rect',{x:0,y:this.size.h,width:this.size.w,height:33,fill:'#f8faf4'}));
    image.append(svgElement('text',{x:10,y:this.size.h+13,fill:'#37493e','font-size':Math.min(10,(this.size.w-20)/Math.max(legend.length,1))},legend));
    image.append(svgElement('text',{x:10,y:this.size.h+27,fill:'#50645a','font-size':Math.min(9,(this.size.w-20)/Math.max(attribution.length,1))},attribution));
    return new XMLSerializer().serializeToString(image);
  }
}

async function rasterizePNG(svg) {
  if (!svg) return null;
  const url = URL.createObjectURL(new Blob([svg],{type:'image/svg+xml;charset=utf-8'}));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 3840;
    canvas.height = 2160;
    const context = canvas.getContext('2d');
    context.drawImage(image,0,0);
    return await new Promise((resolve,reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('无法编码 PNG。')),'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

const isHexColor = (value) => /^#[0-9a-f]{6}$/i.test(value ?? '');
const xml = (value) => String(value).replace(/[&<>"]/g,(char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[char]));
const overlayFont = 'PingFang SC, Noto Sans CJK SC, Microsoft YaHei, sans-serif';

function normalizeNetworkLayers(layers) {
  const result={corridors:[],bureaus:[]};
  for (const kind of Object.keys(result)) for (const item of Array.isArray(layers?.[kind]) ? layers[kind] : []) {
    if (!item) continue;
    const center=item.labelPoint;
    const labelPoint=Array.isArray(center) && coordinatesOf({lon:center[0],lat:center[1]}) ? center : null;
    const points=Array.isArray(item.coordinates) ? item.coordinates : [];
    if (points.length && (points.length < 2 || !points.every((point)=>Array.isArray(point) && coordinatesOf({lon:point[0],lat:point[1]})))) continue;
    if (!points.length && !labelPoint) continue;
    result[kind].push({id:String(item.id ?? ''),name:String(item.name ?? ''),
      color:isHexColor(item.color) ? item.color : kind === 'corridors' ? '#687f88' : '#91739a',
      coordinates:points, labelPoint, visible:item.visible !== false,showLabel:item.showLabel !== false});
  }
  return result;
}


function overlayLabel(x,y,name,size,used) {
  const hardWidth = (Array.from(name).length+1)*size;
  const hardHeight = size+4;
  let best = null;
  for (let radius=0; radius<13 && !best; radius+=1) {
    const dx = 11+radius*13;
    const dy = 8+radius*11;
    for (const [offsetX,offsetY,anchor] of [[dx,-dy,'start'],[-dx,-dy,'end'],[dx,dy+size,'start'],[-dx,dy+size,'end'],[0,-dy,'middle'],[0,dy+size,'middle']]) {
      const tx = x+offsetX, ty = y+offsetY;
      const left = tx-(anchor==='end' ? hardWidth : anchor==='middle' ? hardWidth/2 : 0);
      const box = [left,ty-hardHeight,left+hardWidth,ty+7];
      if (box[0] < 10 || box[1] < 10 || box[2] > 1910 || box[3] > 1070) continue;
      if (used.some((existing) => boxOverlap(box,existing))) continue;
      best={tx,ty,anchor,box};
      break;
    }
  }
  return best;
}

export function buildRouteOverlay(routes, models, stations, colorFor, textColor='#374c42') {
  const lines = new Map();
  const labels = new Map();
  for (const route of routes) {
    for (const segment of models.get(route.id)?.segments ?? []) {
      const oriented = segment.from <= segment.to ? segment.coordinates : [...segment.coordinates].reverse();
      const key = JSON.stringify([segment.kind,oriented]);
      if (!lines.has(key)) lines.set(key,{kind:segment.kind,coords:oriented.map(project),color:colorFor(route.id)});
      for (const name of [segment.from,segment.to]) {
        const station = stations[name];
        const coord = coordinatesOf(station);
        if (!coord) continue;
        const display = station.name || name;
        const stationKey = JSON.stringify([display,coord.map((value)=>value.toFixed(4))]);
        const endpoint = name === route.from || name === route.to;
        if (!labels.has(stationKey) || endpoint) labels.set(stationKey,{display,position:project(coord),endpoint});
      }
    }
  }
  if (!lines.size) return '';
  const {minX,minY,maxX,maxY} = extent([...lines.values()].flatMap((line)=>line.coords));
  const spanX = maxX-minX, spanY = maxY-minY;
  const scale = Math.min(1630/Math.max(15,spanX),844/Math.max(15,spanY));
  const position = ([x,y]) => [(x-(minX+maxX)/2)*scale+960,(y-(minY+maxY)/2)*scale+540];
  const paths = [...lines.values()].map(({kind,coords,color}) => {
    const dash = kind==='mapped' ? ' stroke-dasharray="19 5"' : kind==='schematic' ? ' stroke-dasharray="4 8"' : '';
    const stroke = isHexColor(color) ? color : '#b64d31';
    return `<path d="M${coords.map((point)=>pointString(position(point))).join('L')}" fill="none" stroke="${stroke}" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round"${dash}/>`;
  }).join('');
  const dots = [...labels.values()].map(({display,position:point,endpoint}) => {
    const [x,y] = position(point);
    return `<circle data-route-station="${xml(display)}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${endpoint ? 5 : 4}" fill="#fff" stroke="#374c42" stroke-width="2"/>`;
  }).join('');
  const placed = [];
  const color = isHexColor(textColor) ? textColor : '#374c42';
  const count = labels.size;
  const font = count>130 ? 14 : count>65 ? 17 : 22;
  const text = [...labels.values()].sort((a,b)=>Number(b.endpoint)-Number(a.endpoint)).map(({display,position:point,endpoint})=>{
    const [x,y] = position(point);
    const size = font+(endpoint ? 2 : 0);
    const spot = overlayLabel(x,y,display,size,placed);
    if (spot) placed.push(spot.box);
    const tx = spot?.tx ?? x+5;
    const ty = spot?.ty ?? y-4;
    return `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="${spot?.anchor ?? 'start'}" font-family="${overlayFont}" font-size="${size}" font-weight="${endpoint ? 680 : 570}" fill="${color}">${xml(display)}</text>`;
  }).join('');
  return `<svg xmlns="${namespace}" width="3840" height="2160" viewBox="0 0 1920 1080">${paths}${dots}${text}${exportAttribution}</svg>`;
}

// Accept a qualified city name to distinguish similarly named administrative areas.
function resolveCity(geo, input) {
  const parts=String(input ?? '').normalize('NFKC').trim().split('/');
  if (parts.length > 2 || parts.some((part)=>!part.trim())) return null;
  const province=parts.length===2 ? provinceKey(parts[0]) : '';
  const name=parts.at(-1).trim();
  const inProvince=(value)=>!province || provinceKey(value)===province;
  const candidates=(geo.cities?.features ?? []).filter(({properties:props={}}) =>
    inProvince(props.provinceName ?? props.province) &&
    [props.name,props.fullname].some((value)=>value && cityKey(value)===cityKey(name)));
  // A full administrative name (e.g. 嘉义县) takes priority over a short alias.
  const exact=candidates.filter(({properties:props={}})=>props.fullname===name);
  const matches=exact.length ? exact : candidates;
  if (matches.length > 1) return null;
  if (matches.length===1) {
    const feature=matches[0], props=feature.properties ?? {}, coord=props.labelCenter;
    if (!coordinatesOf({lon:coord?.[0],lat:coord?.[1]})) return null;
    return {coord,id:JSON.stringify([provinceKey(props.provinceName ?? props.province),props.fullname ?? props.name]),feature};
  }
  const stations=Object.values(geo.stations ?? {}).filter((item)=>
    inProvince(item.province) && cityKey(item.city)===cityKey(name) && coordinatesOf(item));
  const groups=new Map();
  for (const item of stations) {
    const id=JSON.stringify([provinceKey(item.province),cityKey(item.city)]);
    if (!groups.has(id)) groups.set(id,item);
  }
  if (groups.size!==1) return null;
  const [id,station]=groups.entries().next().value;
  return {coord:coordinatesOf(station),id};
}

export function routeCityIds(geo, routes) {
  const ids=new Set();
  for (const route of routes) for (const name of route.stops ?? []) {
    const station=geo.stations?.[name];
    if (!station) continue;
    for (const city of [station.city,...(Array.isArray(station.cityAliases) ? station.cityAliases : [])]) {
      if (!city) continue;
      const match=resolveCity(geo,station.province ? `${station.province}/${city}` : city);
      if (match?.feature) ids.add(match.id);
    }
  }
  return ids;
}

// Radiation is a geographic direction overlay, independent of the railway geometry.
export function radiationPairs(geo, radiation = {}) {
  if (!radiation.visible || !radiation.center) return [];
  const from=resolveCity(geo,radiation.center);
  if (!from) return [];
  const seen=new Set([from.id]);
  return (radiation.targets ?? []).flatMap((name) => {
    const to=resolveCity(geo,name);
    if (!to || seen.has(to.id)) return [];
    seen.add(to.id);
    return [{from:from.coord,to:to.coord,name}];
  });
}

function radiationCircle(geo, config = {}) {
  if (!config?.visible) return null;
  const city=resolveCity(geo,config.center);
  if (!city) return null;
  const kilometers=Math.max(50,Math.min(1000,Number(config.radiusKm) || 250));
  const center=project(city.coord);
  const north=project([city.coord[0],city.coord[1]+kilometers/111.2]);
  return {center,radius:Math.hypot(north[0]-center[0],north[1]-center[1])};
}

function radiationGeometry(start, end) {
  const dx=end[0]-start[0], dy=end[1]-start[1], length=Math.hypot(dx,dy);
  if (length < 12) return null;
  const ux=dx/length, uy=dy/length;
  const origin=[start[0]+ux*7,start[1]+uy*7], tip=[end[0]-ux*8,end[1]-uy*8];
  const bend=Math.min(44,length*.13);
  const control=[(origin[0]+tip[0])/2-uy*bend,(origin[1]+tip[1])/2+ux*bend];
  const tangentLength=Math.hypot(tip[0]-control[0],tip[1]-control[1]);
  const tx=(tip[0]-control[0])/tangentLength, ty=(tip[1]-control[1])/tangentLength;
  const base=[tip[0]-tx*10,tip[1]-ty*10];
  return {path:`M${pointString(origin)} Q${pointString(control)} ${pointString(tip)}`,
    head:[tip,[base[0]-ty*4,base[1]+tx*4],[base[0]+ty*4,base[1]-tx*4]]};
}

// Place city labels first; collisions move labels to the nearest free position.
export function layoutMapLabels(items) {
  const boxes=[], placed=[];
  for (const item of items) {
    const [px,py]=item.point, size=item.kind==='province' ? 15 : item.endpoint || item.count>1 ? 13 : 11;
    const width=Array.from(item.name).length*size+8, height=size+7;
    let chosen=null;
    for (let radius=0; radius<=(item.maxRadius ?? 300) && !chosen; radius+=10) {
      const steps=radius ? Math.max(8,Math.ceil(2*Math.PI*radius/14)) : 1;
      for (let i=0;i<steps;i+=1) {
        const angle=-Math.PI/2+i*2*Math.PI/steps;
        const x=px+Math.cos(angle)*radius, y=py-4+Math.sin(angle)*radius;
        const box=[x-width/2,y-size-3,x+width/2,y+4];
        if (box[0]<8 || box[1]<8 || box[2]>1912 || box[3]>1072 || boxes.some((other)=>boxOverlap(box,other))) continue;
        chosen={...item,x,y,box,displaced:radius>14};
        break;
      }
    }
    if (!chosen && item.kind === 'station' && (item.endpoint || item.count>1)) {
      const x=Math.max(8+width/2,Math.min(1912-width/2,px)), y=Math.max(size+11,Math.min(1068,py-4));
      chosen={...item,x,y,box:[x-width/2,y-size-3,x+width/2,y+4],displaced:false};
    }
    if (chosen) {boxes.push(chosen.box); placed.push(chosen);}
  }
  return placed;
}

// Build a complete geographic image independently of the current viewport and UI.
export function buildMapArtwork(geo, routes, models, colorFor, radiation = {}, textColor = '#374c42', circle = {}, networkLayers = {}, visibleRegions = new Set()) {
  const features=geo.provinces?.features ?? [];
  if (!features.length) return '';
  const projected=[];
  const collect=(coords) => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') projected.push(project(coords));
    else coords.forEach(collect);
  };
  features.forEach((feature) => collect(feature.geometry?.coordinates));
  if (!projected.length) return '';
  const {minX,minY,maxX,maxY}=extent(projected);
  const scale=Math.min(1820/Math.max(1,maxX-minX),980/Math.max(1,maxY-minY));
  const tx=960-(minX+maxX)/2*scale, ty=540-(minY+maxY)/2*scale;
  const screen=([x,y]) => [x*scale+tx,y*scale+ty];
  const transform=`translate(${tx} ${ty}) scale(${scale})`;
  const appearance=geo.appearance ?? {};
  const land=isHexColor(appearance.land) ? appearance.land : '#f0f2e8';
  const alt=isHexColor(appearance.landAlternate) ? appearance.landAlternate : '#ebeee3';
  const border=isHexColor(appearance.provinceBorder) ? appearance.provinceBorder : '#a5b3a9';
  const cityBorder=isHexColor(appearance.cityBorder) ? appearance.cityBorder : '#c8d0c3';
  const shapes=features.map((feature,index) => `<path d="${featurePath(feature.geometry)}" fill="${index%4===0 ? alt : land}" stroke="${border}" stroke-width="1" vector-effect="non-scaling-stroke" fill-rule="evenodd"/>`).join('');
  const boundaries=(geo.cities?.features ?? []).map((feature) => `<path d="${featurePath(feature.geometry)}" fill="none" stroke="${cityBorder}" stroke-width=".55" vector-effect="non-scaling-stroke"/>`).join('');
  const activeRegions=(geo.regions ?? []).filter((region)=>visibleRegions.has(region.id));
  const regionShapes=activeRegions.map((region)=>{
    const d=featurePath(region.geometry?.type==='Feature' ? region.geometry.geometry : region.geometry);
    if (!d) return '';
    const color=isHexColor(region.color) ? region.color : '#78985f';
    const opacity=Number.isFinite(Number(region.opacity)) ? Math.max(0,Math.min(1,Number(region.opacity))) : .18;
    return `<path data-region="${xml(region.id)}" d="${d}" fill="${color}" fill-opacity="${opacity}" stroke="${color}" stroke-width="1.2" vector-effect="non-scaling-stroke" fill-rule="evenodd"/>`;
  }).join('');
  const regionLabels=activeRegions.flatMap((region)=>{
    if (!coordinatesOf({lon:region.labelCenter?.[0],lat:region.labelCenter?.[1]})) return [];
    return [{name:region.shortName || region.name,point:screen(project(region.labelCenter)),kind:'region',maxRadius:28,
      color:isHexColor(region.color) ? region.color : '#78985f'}];
  });
  const network=normalizeNetworkLayers(networkLayers);
  const networkLines=Object.entries(network).flatMap(([kind,items]) => items.filter((item)=>item.visible && item.coordinates.length >= 2).map((item) =>
    `<path data-network-line="${xml(item.id)}" d="${linePath(item.coordinates)}" fill="none" stroke="${item.color}" stroke-opacity=".58" stroke-width="${kind==='bureaus' ? 1.2 : 1.5}" stroke-dasharray="${kind==='bureaus' ? '3 5' : '8 5'}" vector-effect="non-scaling-stroke"/>`)).join('');
  const networkLabels=Object.values(network).flatMap((items)=>items.filter((item)=>item.visible && item.labelPoint && item.name && item.showLabel).map((item)=>{
    const [x,y]=screen(project(item.labelPoint));
    return `<text data-network-label="${xml(item.id)}" x="${x}" y="${y}" text-anchor="middle" font-size="11" fill="${item.color}" fill-opacity=".9" paint-order="stroke" stroke="#fff" stroke-width="3">${xml(item.name)}</text>`;
  })).join('');
  const lines=new Map();
  for (const route of routes) for (const segment of models.get(route.id)?.segments ?? []) {
    const coords=segment.from<=segment.to ? segment.coordinates : [...segment.coordinates].reverse();
    const key=JSON.stringify([segment.kind,coords]);
    if (!lines.has(key)) lines.set(key,{segment,coords,color:colorFor(route.id)});
  }
  const tracks=[...lines.values()].map(({segment,coords,color}) => {
    const dash=segment.kind==='mapped' ? '15 4' : segment.kind==='schematic' ? '4 7' : '';
    return `<path d="${linePath(coords)}" fill="none" stroke="${isHexColor(color) ? color : '#b64d31'}" stroke-width="2.2" stroke-opacity=".82" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  }).join('');
  const stationMap = new Map(), stationByName = new Map();
  for (const route of routes) for (const name of new Set(route.stops ?? [])) {
    const station=geo.stations?.[name], coord=coordinatesOf(station);
    if (!coord) continue;
    const display=station.name || name;
    const key=JSON.stringify([display,coord.map((value)=>value.toFixed(4))]);
    const previous=stationMap.get(key) ?? {name:display,point:screen(project(coord)),kind:'station',endpoint:false,count:0,province:provinceKey(station.province),city:cityKey(station.city),maxRadius:28};
    previous.endpoint ||= name === route.from || name === route.to || name === route.stops?.[0] || name === route.stops?.at(-1);
    if (previous.endpoint) previous.maxRadius = 40;
    previous.count += 1;
    stationMap.set(key,previous);
    stationByName.set(name,previous);
  }
  const stationItems=[...stationMap.values()].sort((a,b)=>Number(b.endpoint)-Number(a.endpoint) || b.count-a.count);
  // Prefer route endpoints, configured hubs, provincial capitals and shared stops.
  const majorCities=new Set('北京 天津 上海 重庆 石家庄 太原 呼和浩特 沈阳 长春 哈尔滨 南京 杭州 合肥 福州 南昌 济南 郑州 武汉 长沙 广州 南宁 海口 成都 贵阳 昆明 拉萨 西安 兰州 西宁 银川 乌鲁木齐 深圳 大连 青岛 厦门 宁波 苏州'.split(' '));
  const hubs=new Set(Array.isArray(geo.hubs) ? geo.hubs : []);
  const chosenStations=new Set(stationItems.filter((station)=>station.endpoint));
  for (const route of routes) {
    const stops=route.stops ?? [], candidates=stops.slice(1,-1).flatMap((name,index)=>{
      const station=stationByName.get(name); if (!station) return [];
      const score=(hubs.has(name) ? 1000 : 0)+(majorCities.has(station.city) ? 400 : 0)+Math.min(200,station.count*20);
      return [{station,index:index+1,score}];
    }).sort((a,b)=>b.score-a.score || Math.abs(a.index-(stops.length-1)/2)-Math.abs(b.index-(stops.length-1)/2));
    const selected=[];
    for (const candidate of candidates) {
      if (selected.length >= 3) break;
      if (selected.some((item)=>Math.hypot(item.point[0]-candidate.station.point[0],item.point[1]-candidate.station.point[1])<40)) continue;
      selected.push(candidate.station); chosenStations.add(candidate.station);
    }
  }
  const labelStations=stationItems.filter((station)=>chosenStations.has(station));
  const selectedCityIds=routeCityIds(geo,routes);
  const circles=Array.isArray(circle) ? circle : [circle];
  const cityItems=(geo.cities?.features ?? []).flatMap((feature) => {
    const props=feature.properties ?? {}, center=props.labelCenter;
    const id=JSON.stringify([provinceKey(props.provinceName ?? props.province),props.fullname ?? props.name]);
    if (!selectedCityIds.has(id) || !coordinatesOf({lon:center?.[0],lat:center?.[1]}) ||
      labelStations.some((station)=>station.name === props.name && station.province === provinceKey(props.provinceName ?? props.province))) return [];
    return [{name:props.name,point:screen(project(center)),kind:'city',maxRadius:28,province:provinceKey(props.provinceName ?? props.province)}];
  });
  const provinceItems=features.flatMap((feature) => {
    const name=featureName(feature), center=provinceCenters[name] ?? feature.properties?.center;
    if (!center || cityItems.some((item)=>item.name===name && item.province===name)) return [];
    return [{name,point:screen(project(center)),kind:'province'}];
  });
  const labels=layoutMapLabels([...labelStations,...cityItems,...provinceItems,...regionLabels]).map(({name,kind,x,y,endpoint,count,color:regionColor}) => {
    const station=kind==='station', city=kind==='city';
    const color=kind==='region' ? regionColor : (station || city) && isHexColor(textColor) ? textColor : station || city ? '#374c42' : '#65796f';
    return `<text${station ? ` data-station-label="${xml(name)}"` : ''} x="${x}" y="${y}" text-anchor="middle" font-size="${kind==='province' ? 15 : endpoint || count>1 ? 13 : 11}" font-weight="${endpoint || count>1 ? 700 : 600}" fill="${color}" paint-order="stroke" stroke="#fff" stroke-width="3">${xml(name)}</text>`;
  }).join('');
  const stations=stationItems.map(({name,point:[x,y],endpoint,count}) =>
    `<circle data-map-station="${xml(name)}" cx="${x}" cy="${y}" r="${endpoint || count>1 ? 3.8 : 2.8}" fill="#fff" stroke="#374c42" stroke-width="1.2"/>`).join('');
  const circleMarkup=circles.flatMap((config) => {
    const point=radiationCircle(geo,config);
    const color=isHexColor(config.color) ? config.color : '#3b78a2';
    return point ? [`<circle data-city-radiation-circle="" cx="${point.center[0]}" cy="${point.center[1]}" r="${point.radius}" fill="${color}" fill-opacity=".10" stroke="${color}" stroke-opacity=".7" stroke-width="1.7" stroke-dasharray="8 5" vector-effect="non-scaling-stroke"/>`] : [];
  }).join('');
  const arrows=radiationPairs(geo,radiation).flatMap(({from,to}) => {
    const arrow=radiationGeometry(screen(project(from)),screen(project(to)));
    if (!arrow) return [];
    return [`<path data-city-radiation-arrow="" d="${arrow.path}" fill="none" stroke="#245f8d" stroke-opacity=".82" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="8 5"/><polygon points="${arrow.head.map(pointString).join(' ')}" fill="#245f8d" fill-opacity=".88"/>`];
  }).join('');
  return `<svg xmlns="${namespace}" width="3840" height="2160" viewBox="0 0 1920 1080"><g transform="${transform}">${shapes}${boundaries}${regionShapes}${circleMarkup}${networkLines}${tracks}</g><g font-family="${overlayFont}">${networkLabels}${arrows}${stations}${labels}</g>${exportAttribution}</svg>`;
}
