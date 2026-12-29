import test from 'node:test';
import assert from 'node:assert/strict';
import {WeatherClient} from '../src/weather.mjs';

const geo={results:[{name:'南京',admin1:'江苏',country:'中国',longitude:118.8,latitude:32.1}]};
const time='2026-12-29T10:30';
function setup(t,answers=[]) {
  const client=new WeatherClient();
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    requests.push([new URL(url),options]);
    const next=answers.shift();
    if(next instanceof Error)throw next;
    if(!next)throw new Error('Unexpected network call');
    return next instanceof Response? next : Response.json(next);
  });
  t.after(()=>client.close());
  return {client,requests};
}
test('offline weather capabilities need no account or network',async t=>{
  const {client,requests}=setup(t);
  assert.equal((await client.listTools()).length,4);
  const r=await client.callTool('weather_capabilities');
  assert.match(r.content[0].text,/无实时数据/);
  for(const args of [{city:'南京',days:8},{city:'南京',days:0},{city:'南京',days:1.1},{city:'https://example.org'},{city:'南京',token:'bad'}])
    assert.equal((await client.callTool('weather_forecast',args)).isError,true);
  assert.equal(requests.length,0);
});
test('weather now uses geocoded location, default units and attribution',async t=>{
  const {client,requests}=setup(t,[geo,{current:{time,temperature_2m:0,weather_code:0,relative_humidity_2m:60}}]);
  const r=await client.callTool('weather_now',{city:'南京市'});
  assert.equal(r.isError,false);
  assert.match(r.content[0].text,/江苏 · 南京.*\n.*模型估算\n晴，气温 0°C/);
  assert.match(r.content[0].text,/GeoNames/);
  assert.equal(requests[0][0].searchParams.get('name'),'南京');
  assert.deepEqual(requests.map(([u])=>u.origin),['https://geocoding-api.open-meteo.com','https://api.open-meteo.com']);
  assert.equal(requests[1][0].searchParams.get('latitude'),'32.1');
  for(const [,options] of requests) {
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    assert.ok(options.signal instanceof AbortSignal);
  }
});
test('daily weather displays requested horizon and missing probability',async t=>{
  const {client,requests}=setup(t,[geo,{daily:{time:['2026-12-29'],temperature_2m_min:[-1],temperature_2m_max:[7],weather_code:[3]}}]);
  const r=await client.callTool('weather_forecast',{city:'南京',days:1});
  assert.match(r.content[0].text,/阴，-1 至 7°C，最高降水概率 暂无/);
  assert.equal(requests[1][0].searchParams.get('forecast_days'),'1');
});
test('air quality labels AQI standard and CAMS',async t=>{
  const {client,requests}=setup(t,[geo,{current:{time,us_aqi:50,pm2_5:12}}]);
  const r=await client.callTool('air_quality',{city:'南京'});
  assert.match(r.content[0].text,/美标 AQI 50，PM2.5 12 μg\/m³/);
  assert.match(r.content[0].text,/CAMS ENSEMBLE/);
  assert.equal(requests[1][0].origin,'https://air-quality-api.open-meteo.com');
});
test('missing city, malformed data, server and transport failures do not fabricate results or expose raw errors',async t=>{
  const {client}=setup(t,[{},geo,{current:{time,temperature_2m:null}},new Response('private',{status:500}),new Error('private')]);
  for(let i=0;i<4;i++){
    const r=await client.callTool('weather_now',{city:'南京'});
    assert.equal(r.isError,true);
    assert.doesNotMatch(r.content[0].text,/private/);
  }
  await client.close();
  assert.equal((await client.callTool('weather_now',{city:'南京'})).isError,true);
});
