// Network layers are schematic overlays. They do not represent train stops,
// operational status, exact railway geometry, or administrative boundaries.
const PLAN_SOURCE = 'https://www.nra.gov.cn/jglz/fgzd/gfwj/zt/qt/202104/t20210401_134942.shtml';
const BUREAU_SOURCE = 'https://shanghai.chinatax.gov.cn/zcfw/zcfgk/zzs/201901/P020240527618899538075.pdf';
const OSM_SOURCE = 'https://raw.githubusercontent.com/Yoshi177/China_Railway_GIS/c03a3587743a38cb1b612c306f2e238063fbc898/stations.geojson';

// City order reflects the 2016 plan and the supplied diagram. Separate arrays
// represent branches; they must not be concatenated into one train route.
export const NETWORK_CORRIDORS = [
  {id:'coastal', name:'沿海通道', axis:'纵', color:'#4e9d50', paths:[
    ['大连','秦皇岛','天津','东营','潍坊','青岛','连云港','盐城','南通','上海','宁波','福州','厦门','深圳','湛江','北海'],
    ['丹东','秦皇岛'],['潍坊','烟台','连云港'],['北海','防城港']]},
  {id:'beijing-shanghai', name:'京沪通道', axis:'纵', color:'#d94a43', paths:[
    ['北京','天津','济南','蚌埠','南京','上海'],['南京','杭州'],['蚌埠','合肥','杭州'],
    ['北京','天津','东营','潍坊','临沂','淮安','扬州','南通','上海']]},
  {id:'beijing-hongkong-taipei', name:'京港（台）通道', axis:'纵', color:'#c39820', paths:[
    ['北京','衡水','菏泽','商丘','阜阳','合肥','九江','南昌','赣州','深圳','香港'],
    ['阜阳','黄冈','九江'],['合肥','福州','台北'],['南昌','福州','莆田']]},
  {id:'harbin-hongkong', name:'京哈—京港澳通道', axis:'纵', color:'#2aa6bd', paths:[
    ['哈尔滨','长春','沈阳','北京','石家庄','郑州','武汉','长沙','广州','深圳','香港'],['广州','珠海','澳门']]},
  {id:'hohhot-nanning', name:'呼南通道', axis:'纵', color:'#ed873d', paths:[
    ['呼和浩特','大同','太原','郑州','襄阳','常德','益阳','邵阳','永州','桂林','南宁']]},
  {id:'beijing-kunming', name:'京昆通道', axis:'纵', color:'#3285bb', paths:[
    ['北京','石家庄','太原','西安','成都','昆明'],['西安','重庆','昆明'],['北京','张家口','大同','太原']]},
  {id:'baotou-haikou', name:'包（银）海通道', axis:'纵', color:'#9c5ab5', paths:[
    ['包头','延安','西安','重庆','贵阳','南宁','湛江','海口','三亚'],['银川','西安']]},
  {id:'lanzhou-guangzhou', name:'兰（西）广通道', axis:'纵', color:'#d95f9f', paths:[
    ['兰州','成都','贵阳','广州'],['西宁','成都'],['兰州','重庆','贵阳']]},
  {id:'suifenhe-manzhouli', name:'绥满通道', axis:'横', color:'#4e9d50', paths:[
    ['绥芬河','牡丹江','哈尔滨','齐齐哈尔','海拉尔','满洲里']]},
  {id:'beijing-lanzhou', name:'京兰通道', axis:'横', color:'#d94a43', paths:[
    ['北京','呼和浩特','银川','兰州']]},
  {id:'qingdao-yinchuan', name:'青银通道', axis:'横', color:'#c39820', paths:[
    ['青岛','济南','石家庄','太原','银川']]},
  {id:'land-bridge', name:'陆桥通道', axis:'横', color:'#2aa6bd', paths:[
    ['连云港','徐州','郑州','西安','兰州','西宁','乌鲁木齐']]},
  {id:'yangtze', name:'沿江通道', axis:'横', color:'#ed873d', paths:[
    ['上海','南京','合肥','武汉','重庆','成都'],['南京','安庆','九江','武汉','宜昌','重庆'],['万州','达州','遂宁','成都']]},
  {id:'shanghai-kunming', name:'沪昆通道', axis:'横', color:'#3285bb', paths:[
    ['上海','杭州','南昌','长沙','贵阳','昆明']]},
  {id:'xiamen-chongqing', name:'厦渝通道', axis:'横', color:'#9c5ab5', paths:[
    ['厦门','龙岩','赣州','长沙','常德','张家界','黔江','重庆']]},
  {id:'guangzhou-kunming', name:'广昆通道', axis:'横', color:'#d95f9f', paths:[
    ['广州','南宁','昆明']]},
].map(entry=>({...entry, source:PLAN_SOURCE, kind:'规划通道示意'}));

// Labels denote the city where the company is registered, not a jurisdiction
// polygon or proof that all railway lines in that city belong to the company.
export const RAIL_BUREAUS = [
  ['harbin','哈尔滨局','哈尔滨'],['shenyang','沈阳局','沈阳'],['beijing','北京局','北京'],
  ['taiyuan','太原局','太原'],['hohhot','呼和浩特局','呼和浩特'],['zhengzhou','郑州局','郑州'],
  ['wuhan','武汉局','武汉'],['xian','西安局','西安'],['jinan','济南局','济南'],['shanghai','上海局','上海'],
  ['nanchang','南昌局','南昌'],['guangzhou','广州局','广州'],['nanning','南宁局','南宁'],
  ['chengdu','成都局','成都'],['kunming','昆明局','昆明'],['lanzhou','兰州局','兰州'],
  ['urumqi','乌鲁木齐局','乌鲁木齐'],['qinghai-tibet','青藏集团','西宁'],
].map(([id,name,city])=>({id,name,city,source:BUREAU_SOURCE}));

// Source-verifiable examples only: not a complete catalogue, and city-center
// connection geometry is approximate. Source dates and range remain visible.
export const BUREAU_SEGMENTS = [
  {bureau:'harbin', name:'滨洲线（哈尔滨—满洲里）', path:['哈尔滨','大庆','齐齐哈尔','海拉尔','满洲里'],
    source:'https://ewenke.gov.cn/file_hlbe/11/202407/20240712105411364b4mt89.pdf', asOf:'2024'},
  {bureau:'beijing', name:'京津城际（北京—天津）', path:['北京','天津'],
    source:'https://gzw.beijing.gov.cn/yggq/sgqy/201812/t20181226_10592.html', asOf:'2024-12-31'},
  {bureau:'zhengzhou', name:'京广线（安阳—郑州—临颍）', path:['安阳','郑州','临颍'],
    source:'https://www.tlzhengzhou.jcy.gov.cn/sitesources/zztlfy/page_pc/zl/jtzn/article5352d6132be04a358485859899659b02.html', asOf:'来源未明示'},
  {bureau:'zhengzhou', name:'陇海线（虞城—郑州—潼关）', path:['虞城','郑州','潼关'],
    source:'https://www.tlzhengzhou.jcy.gov.cn/sitesources/zztlfy/page_pc/zl/jtzn/article5352d6132be04a358485859899659b02.html', asOf:'来源未明示'},
  {bureau:'shanghai', name:'京沪线（高资—南翔）', path:['高资','无锡','南翔'],
    source:'https://www.shanghai.gov.cn/nw4411/20240620/2cd6d6bc2ec745fab6154963402eb5d9.html', asOf:'2024'},
  {bureau:'shanghai', name:'沪昆线（上海西—嘉善）', path:['上海西','嘉善'],
    source:'https://www.shanghai.gov.cn/nw4411/20240620/2cd6d6bc2ec745fab6154963402eb5d9.html', asOf:'2024'},
  {bureau:'wuhan', name:'京广线（大花岭—蒲圻局界附近）', path:['大花岭','咸宁','蒲圻'],
    source:'https://www.jiangxia.gov.cn/xxgk_22343/zc/qtwj/gsgg_22348/202308/t20230814_2246554.shtml', asOf:'2023'},
  {bureau:'guangzhou', name:'京广线（蒲圻局界附近—赵李桥）', path:['蒲圻','赵李桥'],
    source:'https://www.jiangxia.gov.cn/xxgk_22343/zc/qtwj/gsgg_22348/202308/t20230814_2246554.shtml', asOf:'2023'},
  {bureau:'nanning', name:'湘桂线（永州—黎塘）', path:['永州','桂林','柳州','黎塘'],
    source:'https://www.cneb.gov.cn/yjxw/gnxw/20220526/t20220526_525837993.html', asOf:'2022'},
  {bureau:'nanning', name:'南广线（宾阳—郁南）', path:['宾阳','梧州','郁南'],
    source:'https://www.cneb.gov.cn/yjxw/gnxw/20220526/t20220526_525837993.html', asOf:'2022'},
].map(entry=>({...entry, kind:'局属线路示意'}));

// OSM station positions fill names absent from the supplied prefecture-level map.
// These are only anchors for a schematic, not traced railway geometry.
const STATION_ANCHORS = {
  绥芬河:[[131.1289809,44.4037529],8948902792], 海拉尔:[[119.7356021,49.2287551],9160197909],
  满洲里:[[117.44403,49.5841146],9160197905], 万州:[[108.3950425,30.7569356],1667611895],
  黔江:[[108.7899045,29.4441707],1681825133], 临颍:[[113.914648,33.8082207],10120263953],
  潼关:[[110.2428107,34.5369104],2940217737], 高资:[[119.2903872,32.1750215],1709805051],
  南翔:[[121.3222534,31.2776686],1709861023], 上海西:[[121.398156,31.2646031],7169128140],
  嘉善:[[120.9122492,30.8515431],9660857768], 蒲圻:[[113.8714671,29.7017285],8330592279],
  赵李桥:[[113.7139913,29.5675579],8330598971], 黎塘:[[109.1287556,23.196591],7911621940],
  宾阳:[[109.0879476,23.2195315],4804713181], 郁南:[[111.4641282,23.2479552],4346679979],
};
const BUREAU_PALETTE = ['#c44e4e','#169c78','#d19528','#3888ae','#8d69ac','#bd6f39'];
const validPoint = point => Array.isArray(point) && point.length >= 2 && point.slice(0,2).every(Number.isFinite) &&
  point[0]>=70 && point[0]<=140 && point[1]>=15 && point[1]<=55;

/**
 * Returns arrays of drawable WGS84 schematic paths, plus explicit omissions.
 * administrative is the data/administrative.json object; geo is data/geo.json
 * or the selected mode's equivalent. It never mutates either input.
 * corridorId groups the pieces of one of 16 user-visible switches; bureauId
 * groups labels and source-backed example paths for each of the 18 companies.
 */
export function buildNetworkLayers(administrative = {}, geo = {}) {
  const cityFeatures = administrative?.cities?.features ?? [];
  const cities = new Map();
  for (const feature of cityFeatures) {
    const p=feature?.properties ?? {};
    if (p.name && validPoint(p.labelCenter) && !cities.has(p.name)) cities.set(p.name,p.labelCenter.slice(0,2));
  }
  const resolve = name => {
    if (cities.has(name)) return cities.get(name);
    const fixed=STATION_ANCHORS[name]?.[0];
    if (validPoint(fixed)) return fixed.slice();
    const station=geo?.stations?.[name], position=[station?.lon,station?.lat];
    return validPoint(position) ? position : null;
  };
  const missing = new Set();
  // Missing anchors break a line; skipping an unknown point would draw an
  // unsupported connection across it.
  const chunks = names => {
    const output=[];let points=[], currentNames=[];
    const flush=()=>{if(points.length>=2) output.push({points,names:currentNames});points=[];currentNames=[];};
    for (const name of names) {
      const point=resolve(name);
      if (!point) {missing.add(name);flush();}
      else {points.push(point);currentNames.push(name);}
    }
    flush();return output;
  };
  const corridors = [];
  for (const corridor of NETWORK_CORRIDORS) {
    let part=0, labelAssigned=false;
    for (const path of corridor.paths) for (const chunk of chunks(path)) {
      const showLabel=!labelAssigned;labelAssigned=true;
      corridors.push({id:`${corridor.id}-${part++}`,corridorId:corridor.id,name:corridor.name,axis:corridor.axis,
        color:corridor.color,coordinates:chunk.points,labelPoint:chunk.points[Math.floor(chunk.points.length/2)],
        visible:true,showLabel,kind:corridor.kind,source:corridor.source,nodeNames:chunk.names});
    }
  }
  const bureaus=[], byId=new Map();
  RAIL_BUREAUS.forEach((bureau,index)=>{
    const point=resolve(bureau.city), color=BUREAU_PALETTE[index % BUREAU_PALETTE.length];
    byId.set(bureau.id,{...bureau,color});
    if (!point) {missing.add(bureau.city);return;}
    bureaus.push({id:`bureau-${bureau.id}`,bureauId:bureau.id,name:bureau.name,color,coordinates:[],labelPoint:point,
      visible:true,showLabel:true,kind:'总部城市标注',source:bureau.source});
  });
  BUREAU_SEGMENTS.forEach((segment,index)=>{
    const bureau=byId.get(segment.bureau);
    if (!bureau) return;
    for (const [part,chunk] of chunks(segment.path).entries()) {
      bureaus.push({id:`bureau-${segment.bureau}-${index}-${part}`,bureauId:segment.bureau,name:bureau.name,lineName:segment.name,
        color:bureau.color,coordinates:chunk.points,labelPoint:chunk.points[Math.floor(chunk.points.length/2)],visible:true,
        showLabel:false,kind:segment.kind,source:segment.source,asOf:segment.asOf,nodeNames:chunk.names});
    }
  });
  return {corridors,bureaus,missing:[...missing].sort(),sources:{plan:PLAN_SOURCE,bureaus:BUREAU_SOURCE,stationAnchors:OSM_SOURCE},
    notes:{corridors:'2016年规划通道示意，含支线和规划区段，不代表实际轨道、列车经停或当前运营状态。',
      bureaus:'铁路局总部城市与少量有出处的局属线路示意，资料年代不一；缺失不代表无管辖，非精确边界。'}};
}
