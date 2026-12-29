// Public, keyless Open-Meteo endpoints. The free API is for non-commercial use.
const endpoints = {
  geo: 'https://geocoding-api.open-meteo.com/v1/search',
  weather: 'https://api.open-meteo.com/v1/forecast',
  air: 'https://air-quality-api.open-meteo.com/v1/air-quality'
};
const terms = '免费接口仅限非商业使用。https://open-meteo.com/en/terms';
const source = '数据由 Open-Meteo 提供 https://open-meteo.com/ ，地名来自 GeoNames https://www.geonames.org/ 。单位与描述经格式化，数据许可 CC BY 4.0 https://creativecommons.org/licenses/by/4.0/ 。';
const airSource = '空气质量数据来自 Copernicus CAMS（含欧洲 CAMS ENSEMBLE），经 Open-Meteo 提供 https://open-meteo.com/en/docs/air-quality-api#attribution 。';
const city = {type:'string', minLength:2, maxLength:80, description:'城市名，例如南京、London。请勿输入详细地址。'};
const specs = [
  ['weather_capabilities','离线查看天气工具说明，无需联网。',{}],
  ['weather_now','查询当前天气模型估算值。'+terms,{city}],
  ['weather_forecast','从当地今天起查询未来 1 至 7 天的天气。'+terms,{city,days:{type:'integer',minimum:1,maximum:7,default:3}}],
  ['air_quality','查询 CAMS 空气质量模型估算值和美标 AQI。'+terms,{city}]
];
function response(text,isError=false) { return {content:[{type:'text',text}],isError}; }
function requireData(value) { if(!value) throw new Error('Unavailable'); }
async function readJson(url,query,signal) {
  const target=new URL(url);
  target.search=new URLSearchParams(query).toString();
  const reply=await fetch(target,{signal,redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',headers:{Accept:'application/json'}});
  requireData(reply.ok && reply.body);
  const chunks=[];
  let bytes=0;
  for await(const chunk of reply.body) {
    bytes+=chunk.byteLength;
    requireData(bytes<=256*1024);
    chunks.push(chunk);
  }
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  requireData(body && !body.error);
  return body;
}
function label(v) {
  return typeof v==='string' && /^[\p{L}\p{M}\p{Zs}.'’·\d()-]{1,90}$/u.test(v) ? v : '';
}
function condition(code) {
  if(code===0) return '晴';
  if(!Number.isInteger(code))return '天气类型缺失';
  const groups=[
    [[1],'大部晴'],[[2],'多云'],[[3],'阴'],[[45,48],'雾'],[[51,53,55],'毛毛雨'],
    [[56,57,66,67],'冻雨'],[[61,63,65],'雨'],[[71,73,75,77],'雪'],
    [[80,81,82],'阵雨'],[[85,86],'阵雪'],[[95],'雷暴'],[[96,99],'雷暴伴冰雹']
  ];
  return groups.find(([codes])=>codes.includes(code))?.[1] || '未知天气类型';
}
function display(value,unit) {return Number.isFinite(value)?value+unit:'暂无';}
function currentText(current,air) {
  requireData(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(current?.time));
  const time=current.time.replace('T',' ');
  if(air) {
    requireData([current.us_aqi,current.pm2_5,current.pm10].some(Number.isFinite));
    return time+' 空气质量模型估算\n美标 AQI '+display(current.us_aqi,'')+
      '，PM2.5 '+display(current.pm2_5,' μg/m³')+'，PM10 '+display(current.pm10,' μg/m³');
  }
  requireData(Number.isFinite(current.temperature_2m));
  return time+' 当前天气模型估算\n'+condition(current.weather_code)+'，气温 '+display(current.temperature_2m,'°C')+
    '，体感 '+display(current.apparent_temperature,'°C')+'，相对湿度 '+display(current.relative_humidity_2m,'%')+
    '，风速 '+display(current.wind_speed_10m,' km/h');
}
function dailyText(daily,days) {
  requireData(Array.isArray(daily?.time) && daily.time.length===days);
  return '逐日天气模型预报\n'+daily.time.map((d,i)=>{
    const min=daily.temperature_2m_min?.[i], max=daily.temperature_2m_max?.[i];
    requireData(/^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(min) && Number.isFinite(max));
    return d+' '+condition(daily.weather_code?.[i])+'，'+min+' 至 '+max+'°C，最高降水概率 '+display(daily.precipitation_probability_max?.[i],'%');
  }).join('\n');
}
export class WeatherClient {
  #cancel=new AbortController();
  async listTools() {
    return specs.map(([name,description,properties])=>({
      name,description,annotations:{readOnlyHint:true,openWorldHint:name!=='weather_capabilities'},
      inputSchema:{type:'object',properties:structuredClone(properties),required:properties.city?['city']:[],additionalProperties:false}
    }));
  }
  async callTool(name,args={}) {
    const spec=specs.find(([n])=>name===n);
    if(this.#cancel.signal.aborted || !spec || !args || typeof args!=='object' || Array.isArray(args) ||
      Object.keys(args).some(k=>!Object.hasOwn(spec[2],k))) return response('天气工具或参数无效。',true);
    if(name==='weather_capabilities') return response('离线能力说明，未联网，无实时数据。\nweather_now 当前天气模型估算\nweather_forecast 未来 1 至 7 天预报，默认 3 天\nair_quality 空气质量模型估算（美标 AQI）\n在线查询会将城市名发送给 Open-Meteo 地名检索，再用匹配城市的坐标查询模型数据。\n'+terms);
    const days=Object.hasOwn(args,'days')?args.days:3;
    const place=typeof args.city==='string'?args.city.trim():'';
    if(!label(place)||place.length<2||place.length>80||!Number.isInteger(days)||days<1||days>7)
      return response('请提供城市名，预报天数应为 1 到 7 的整数。',true);
    try {
      const signal=AbortSignal.any([this.#cancel.signal,AbortSignal.timeout(15000)]);
      const search=place.replace(/^([\p{Script=Han}]{2,})市$/u,'$1');
      const geo=await readJson(endpoints.geo,{name:search,count:5,language:'zh',format:'json'},signal);
      if(!Array.isArray(geo.results)||!geo.results.length) return response('未找到该城市，请核对名称。',true);
      const best=geo.results.find(g=>g.name===place||g.name===search)||geo.results[0];
      const {latitude,longitude}=best;
      requireData(Number.isFinite(latitude)&&Number.isFinite(longitude)&&Math.abs(latitude)<=90&&Math.abs(longitude)<=180&&label(best.name));
      const location=[...new Set([best.country,best.admin1,best.name].map(label).filter(Boolean))].join(' · ');
      const air=name==='air_quality', forecast=name==='weather_forecast';
      const query={latitude,longitude,timezone:'auto'};
      if(forecast) {
        query.forecast_days=days;
        query.daily='weather_code,temperature_2m_min,temperature_2m_max,precipitation_probability_max';
      } else {
        query.current=air?'us_aqi,pm2_5,pm10':'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code';
      }
      const data=await readJson(air?endpoints.air:endpoints.weather,query,signal);
      const body=forecast?dailyText(data.daily,days):currentText(data.current,air);
      return response(location+'（当地时间）\n'+body+'\n'+(air?airSource+'\n':'')+source);
    } catch {
      return response('无法获取完整天气数据，请检查网络、服务状态或稍后再查。',true);
    }
  }
  async close() { this.#cancel.abort(); }
}
