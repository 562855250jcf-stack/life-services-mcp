import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {connect, providers, localOptions} from '../plugins/life-services/src/providers.mjs';
import {Hub} from '../plugins/life-services/src/hub.mjs';

const entry=fileURLToPath(new URL('../plugins/life-services/server.mjs',import.meta.url));

test('clean session can call the offline weather tool without DSH or account configuration',()=>{
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^LIFE_/i.test(k)));
  const args={service:'weather',action:'weather_capabilities',params:{}};
  const messages=[
    {id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'ci',version:'1'}}},
    {method:'notifications/initialized'}, {id:2,method:'tools/call',params:{name:'life_services',arguments:{}}},
    {id:3,method:'tools/call',params:{name:'life_query',arguments:args}},
    {id:4,method:'tools/call',params:{name:'life_prepare',arguments:{service:'luckin',action:'createOrder',params:{},summary:'禁用测试'}}}
  ];
  const input=messages.map(m=>JSON.stringify({jsonrpc:'2.0',...m})).join('\n')+'\n';
  const r=spawnSync(process.execPath,[entry],{env,windowsHide:true,input,encoding:'utf8',timeout:10000});
  assert.equal(r.status,0);assert.equal(r.stderr,'');
  const [,list,query,prepare]=r.stdout.trim().split('\n').map(s=>JSON.parse(s).result);
  const directory=JSON.parse(list.content[0].text);
  assert.ok(directory.length>=8);
  assert.match(directory.find(x=>x.id==='rail').config,/LIFE_RAIL_ENTRY/);
  assert.match(directory.find(x=>x.id==='luckin').config,/LIFE_LUCKIN_TOKEN/);
  assert.equal(query.isError,false);
  assert.match(query.content[0].text,/未联网/);
  assert.equal(prepare.isError,true);
  assert.match(prepare.content[0].text,/只读/);
});

test('write-disabled sessions neither list writes as enabled nor accept receipts',async t=>{
  let calls=0;
  const hub=new Hub(()=>({
    async listTools(){return [{name:'createOrder',inputSchema:{type:'object'}}];},
    async callTool(){calls++;},
    async close(){}
  }),Date.now,false);
  t.after(()=>hub.close());
  const r=await hub.run('life_tools',{service:'luckin'});
  assert.equal(JSON.parse(r.content[0].text).tools[0].mode,'disabled');
  const s=await hub.run('life_confirm',{receipt:'random',confirmed:true,summary:'test'});
  assert.equal(s.isError,true);
  assert.equal(calls,0);
});

test('standalone service routing checks the exact provider and never needs a personal profile',async()=>{
  for(const id of ['amap','didi','hotel','luckin','mcd']){
    const p=providers.get(id);
    assert.throws(()=>connect(p,{}),/未设置/);
    const variable='LIFE_'+id.toUpperCase()+'_'+(p.auth==='key'?'KEY':'TOKEN');
    const options=localOptions(p,{[variable]:'fixture-only'});
    assert.equal(new URL(options.url).hostname,new URL(p.endpoint).hostname);
    if(p.auth==='key') assert.equal(new URL(options.url).searchParams.get('key'),'fixture-only');
    else assert.equal(options.headers.Authorization,'Bearer fixture-only');
    await connect(p,{[variable]:'fixture-only'}).close();
  }
  for(const id of ['rail','flyai']){
    const p=providers.get(id),k='LIFE_'+id.toUpperCase()+'_ENTRY';
    assert.throws(()=>connect(p,{[k]:'./other.mjs'}),/绝对路径/);
    await connect(p,{[k]:entry}).close();
  }
});
