import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('../scripts/dsh-config.mjs',import.meta.url));
const entry = fileURLToPath(new URL('../plugins/life-services/server.mjs',import.meta.url));
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'life test 中文-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const profile = join(home,'.dsh','profiles','desktop');
  mkdirSync(profile,{recursive:true});
  const run = (args=[],input='') => spawnSync(process.execPath,args,{
    cwd:home, windowsHide:true, encoding:'utf8', timeout:10000, input,
    env:{...process.env, HOME:home, USERPROFILE:home}
  });
  return {run, file:join(profile,'cordis.patch.yml')};
}

test('DSH patch uses quoted absolute paths and starts a real MCP stdio session from another cwd',t=>{
  const {run}=fixture(t);
  const r=run([script]);
  assert.equal(r.status,0);
  assert.equal(r.stderr,'');
  assert.match(r.stdout,/^- insert:\n    - id: mcp-life\n/m);
  assert.match(r.stdout,/serverName: life\n    transport: stdio/);
  const command=JSON.parse(r.stdout.match(/^    command: (.+)$/m)[1]);
  const arg=JSON.parse(r.stdout.match(/^      - (".+")$/m)[1]);
  assert.equal(command,process.execPath);
  assert.equal(arg,entry);
  const input=[
    {id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'dsh-test',version:'1'}}},
    {method:'notifications/initialized'}, {id:2,method:'tools/list',params:{}}
  ].map(req=>JSON.stringify({jsonrpc:'2.0',...req})).join('\n')+'\n';
  const server=run([arg],input);
  assert.equal(server.status,0);
  const messages=server.stdout.trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(messages[0].result.protocolVersion,'2025-06-18');
  assert.ok(messages[1].result.tools.some(t=>t.name==='life_services'));
});

test('DSH --check is conservative, read-only and never prints profile content',t=>{
  const {run,file}=fixture(t);
  const snippet=run([script]).stdout;
  const existing='- id: mcp-life-weather\n  config:\n    serverName: life-weather\n    apiKey: MOCK_PRIVATE_VALUE\n';
  const check=()=>run([script,'--check']);
  assert.equal(check().status,2);
  for(const [body,status] of [
    [existing,1],[existing+snippet,0],[existing+snippet+snippet,2],
    [existing+snippet.replace('150000','90000'),2],[existing+"- id: 'mcp-life'\n",2]
  ]){
    const bytes='\uFEFF'+body.replace(/\n/g,'\r\n');
    writeFileSync(file,bytes);
    const r=check();
    assert.equal(r.status,status);
    assert.doesNotMatch(r.stdout+r.stderr,/MOCK_PRIVATE_VALUE/);
    assert.equal(readFileSync(file,'utf8'),bytes);
  }
  assert.equal(run([script,'--install']).status,2);
});
