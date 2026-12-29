import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
function call(input,argv=[]) {
  const r=spawnSync(process.execPath,['server.mjs',...argv],{cwd:root,windowsHide:true,encoding:'utf8',input,timeout:8000});
  assert.equal(r.signal,null);assert.ifError(r.error);return r;
}
test('plugin entry handles the MCP lifecycle, invalid messages and rejects unapproved writes',()=>{
  let seq=1;
  const frame=(method,params={})=>JSON.stringify({jsonrpc:'2.0',id:seq++,method,params});
  const lines=[
    frame('tools/list'),'{',frame('initialize',{protocolVersion:'2025-06-18'}),
    JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'}),frame('ping'),frame('tools/list'),
    frame('tools/call',{name:'life_query',arguments:{service:'mcd',action:'create-order',params:{}}}),
    frame('tools/call',{name:'life_confirm',arguments:{confirmed:true,receipt:'invalid',summary:'test'}}),
    frame('tools/call',{name:'not_a_tool'}),frame('fake')
  ];
  const r=call(lines.join('\n')+'\n');
  assert.equal(r.status,0);assert.equal(r.stderr,'');
  const rows=r.stdout.trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(rows.length,9);
  assert.equal(rows[0].error.code,-32002);assert.equal(rows[1].error.code,-32700);
  assert.equal(rows[2].result.protocolVersion,'2025-06-18');
  assert.equal(rows[2].result.serverInfo.name,'life-services');
  assert.deepEqual(rows[3].result,{});
  const tools=rows[4].result.tools;
  assert.equal(tools.length,6);assert.equal(tools.find(v=>v.name==='life_confirm').annotations.destructiveHint,true);
  assert.equal(rows[5].result.isError,true);assert.equal(rows[6].result.isError,true);
  assert.equal(rows[7].error.code,-32602);assert.equal(rows[8].error.code,-32601);
});
test('command line supports inspection only and blocks submitting actions',()=>{
  for(const cmd of ['life_confirm','prepare','confirm','pay']){
    const r=call('{}',[cmd]);assert.notEqual(r.status,0);assert.equal(r.stdout,'');
  }
  const r=call('{}',['query','didi','taxi_create_order']);
  assert.notEqual(r.status,0);assert.match(r.stdout,/查询操作/);
});
test('local plugin manifest, executable, skill and registered services agree',()=>{
  const json=rel=>JSON.parse(readFileSync(new URL('../'+rel,import.meta.url),'utf8'));
  const manifest=json('.codex-plugin/plugin.json'),mcp=json(manifest.mcpServers);
  assert.equal(manifest.name,json('package.json').name);
  assert.equal(manifest.version,json('package.json').version);
  assert.equal(mcp.mcpServers.life.command,'node');
  assert.deepEqual(mcp.mcpServers.life.args,['./server.mjs']);
  assert.match(readFileSync(new URL('../skills/life-services/SKILL.md',import.meta.url),'utf8'),/life_prepare/);
  assert.equal(json('providers.json').length>=9,true);
});
