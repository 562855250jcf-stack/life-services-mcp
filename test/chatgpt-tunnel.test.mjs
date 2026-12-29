import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {tunnel} from '../scripts/chatgpt-tunnel.mjs';
import {createGateway, MAX_FRAME} from '../plugins/life-services/src/chatgpt-rpc.mjs';
import {createMcpServer} from '../plugins/life-services/src/chatgpt-http.mjs';

const entry = fileURLToPath(new URL('../plugins/life-services/chatgpt.mjs', import.meta.url));
const fake = {
  CONTROL_PLANE_TUNNEL_ID: 'tunnel_' + '0'.repeat(32),
  CONTROL_PLANE_API_KEY: 'fixture-control-plane',
  OPENAI_ADMIN_KEY: 'fixture-admin',
  LIFE_ENABLE_WRITES: '1',
  LIFE_USE_DSH: '1',
  LIFE_LUCKIN_TOKEN: 'fixture-coffee',
  LIFE_HOTEL_TOKEN: 'fixture-hotel',
  MCP_SERVER_URL: 'https://example.invalid/',
  CONTROL_PLANE_BASE_URL: 'https://example.invalid/',
  NODE_OPTIONS: 'must-not-be-inherited'
};
const rpc = (id, method, params = {}) => ({jsonrpc: '2.0', id, method, params});
const init = rpc(1, 'initialize', {protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'test', version: '1'}});
const call = (id, name, args) => rpc(id, 'tools/call', {name, arguments: args});
const offline = {service: 'weather', action: 'weather_capabilities', params: {}};
const raw = frames => frames.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join('\n') + '\n';

function runStdio(messages, env) {
  const r = spawnSync(process.execPath, [entry], {
    input: raw(messages), env, encoding: 'utf8', timeout: 10000, windowsHide: true
  });
  assert.ifError(r.error);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.doesNotMatch(r.stdout, /fixture-|CONTROL_PLANE_API_KEY|LIFE_LUCKIN_TOKEN/);
  return r.stdout.trim().split('\n').map(line => JSON.parse(line));
}

test('stdio launch uses a dedicated read-only process, restricted environment and real offline tool', async () => {
  const status = await tunnel(['run'], fake, async (args, env) => {
    assert.deepEqual(args, ['run']);
    assert.equal(env.CONTROL_PLANE_API_KEY, fake.CONTROL_PLANE_API_KEY);
    assert.equal(env.LIFE_CHATGPT_SERVICES, 'weather');
    for (const key of ['OPENAI_ADMIN_KEY', 'MCP_SERVER_URL', 'CONTROL_PLANE_BASE_URL', 'NODE_OPTIONS',
      'LIFE_LUCKIN_TOKEN', 'LIFE_HOTEL_TOKEN', 'LIFE_ENABLE_WRITES', 'LIFE_USE_DSH']) assert.equal(env[key], undefined);
    assert.equal(env.MCP_COMMAND, JSON.stringify(process.execPath) + ' ' + JSON.stringify(entry));
    const [first, initialized, listing, directory, detail, query, unselected, hidden] = runStdio([
      rpc(0, 'tools/list'), init, rpc(undefined, 'notifications/initialized'), rpc(2, 'tools/list'),
      call(3, 'life_services', {}), call(4, 'life_tools', {service: 'weather'}),
      call(5, 'life_query', offline), call(6, 'life_tools', {service: 'luckin'}),
      call(7, 'life_confirm', {})
    ], {...env, LIFE_ENABLE_WRITES: '1', LIFE_USE_DSH: '1'});
    assert.equal(first.error.code, -32002);
    assert.equal(initialized.result.protocolVersion, '2025-11-25');
    assert.deepEqual(listing.result.tools.map(t => t.name), ['life_services', 'life_tools', 'life_query']);
    assert.deepEqual(JSON.parse(directory.result.content[0].text).map(s => s.id), ['weather']);
    assert.equal(JSON.parse(detail.result.content[0].text).tools.length, 4);
    assert.match(query.result.content[0].text, /未联网/);
    assert.equal(unselected.result.isError, true);
    assert.equal(hidden.error.code, -32602);
    return 0;
  });
  assert.equal(status, 0);
});

test('stdio can serve modern discovery before initialize and recover after an oversized frame', () => {
  const _meta = {'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}};
  const [big, malformed, discovery, reply] = runStdio([
    'x'.repeat(MAX_FRAME + 1), '{', rpc(1, 'server/discover', {_meta}),
    rpc(2, 'tools/call', {_meta, name: 'life_query', arguments: offline})
  ], {LIFE_ENABLE_WRITES: '1'});
  assert.equal(big.error.code, -32600);
  assert.equal(malformed.error.code, -32700);
  assert.equal(discovery.result.resultType, 'complete');
  assert.equal(reply.result.isError, false);
});

test('HTTP tunnel launcher scopes static authorization to a temporary server and closes it on exit', async () => {
  let lastAuth, url;
  for (const command of ['doctor', 'run']) {
    const exit = await tunnel([command, '--http'], fake, async (args, env) => {
      assert.deepEqual(args, command === 'doctor' ? ['doctor', '--explain'] : ['run']);
      assert.equal(env.MCP_COMMAND, undefined);
      assert.equal(env.LIFE_LUCKIN_TOKEN, undefined);
      assert.equal(env.MCP_OAUTH_DISCOVERY, 'disabled');
      assert.equal(env.MCP_EXTRA_HEADERS, 'Authorization: env:LIFE_HTTP_AUTH');
      assert.match(env.LIFE_HTTP_AUTH, /^Bearer [A-Za-z0-9_-]{43}$/);
      assert.notEqual(lastAuth, env.LIFE_HTTP_AUTH);
      lastAuth = env.LIFE_HTTP_AUTH;
      url = env.MCP_SERVER_URL;
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      const r = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
        headers: {Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', Authorization: lastAuth},
        body: JSON.stringify(call(1, 'life_query', offline))
      });
      assert.equal(r.status, 200);
      assert.match((await r.json()).result.content[0].text, /未联网/);
      return 7;
    });
    assert.equal(exit, 7);
    await assert.rejects(fetch(url, {redirect: 'error', signal: AbortSignal.timeout(1000)}));
  }
});

test('invalid settings fail closed without calling the CLI or displaying secrets', async () => {
  for (const args of [['init'], ['run', '--write'], ['doctor', '--http', 'extra']]) {
    await assert.rejects(tunnel(args, fake, assert.fail), /usage/);
  }
  for (const override of [{CONTROL_PLANE_API_KEY: ''}, {CONTROL_PLANE_TUNNEL_ID: 'fixture-id'}, {LIFE_CHATGPT_SERVICES: 'weather,unknown'}]) {
    await assert.rejects(tunnel(['run'], {...fake, ...override}, assert.fail), /configuration|未审核/);
  }
  for (const token of [undefined, '', 'too-short', 'a'.repeat(40) + ' ']) {
    assert.throws(() => createMcpServer({token}), /LIFE_HTTP_TOKEN/);
  }
  const r = spawnSync(process.execPath, [entry, '--http'], {encoding: 'utf8', env: {LIFE_HTTP_TOKEN: 'fixture-bad'}, timeout: 3000});
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout + r.stderr, /fixture-bad/);
});

test('opt-in Luckin queries use a mock provider and exclude orders, writes and reflected credentials', async t => {
  const calls = [];
  let reflect = false;
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).hostname, 'gwmcp.lkcoffee.com');
    assert.equal(options.headers.get('Authorization'), 'Bearer ' + fake.LIFE_LUCKIN_TOKEN);
    const {id, method, params} = JSON.parse(options.body);
    const ok = result => Response.json({jsonrpc: '2.0', id, result});
    if (method === 'initialize') return ok({protocolVersion: '2025-11-25', capabilities: {tools: {}}});
    if (method === 'notifications/initialized') return new Response(null, {status: 202});
    if (method === 'tools/list') return ok({tools: ['queryShopList', 'queryOrderDetailInfo', 'createOrder', 'cancelOrder']
      .map(name => ({name, inputSchema: {type: 'object', properties: {}, additionalProperties: false}}))});
    assert.equal(method, 'tools/call');
    calls.push(params.name);
    return ok({content: [{type: 'text', text: reflect ? fake.LIFE_LUCKIN_TOKEN : 'fixture-shop'}]});
  });
  const env = {...fake, LIFE_CHATGPT_SERVICES: 'weather,luckin'};
  const gateway = createGateway(env);
  await gateway(init);
  for (const action of ['createOrder', 'cancelOrder', 'queryOrderDetailInfo', 'previewOrder', 'switchProduct']) {
    const reply = await gateway(call(2, 'life_query', {service: 'luckin', action, params: {}}));
    assert.equal(reply.body.result.isError, true);
  }
  assert.equal(fetch.mock.callCount(), 0);
  const list = await gateway(call(3, 'life_tools', {service: 'luckin'}));
  assert.deepEqual(JSON.parse(list.body.result.content[0].text).tools.map(t => t.action), ['queryShopList']);
  const query = call(4, 'life_query', {service: 'luckin', action: 'queryShopList', params: {}});
  const reply = await gateway(query);
  assert.match(reply.body.result.content[0].text, /fixture-shop/);
  reflect = true;
  const blocked = await gateway(query);
  assert.equal(blocked.body.result.isError, true);
  assert.doesNotMatch(JSON.stringify(blocked), /fixture-coffee/);
  assert.deepEqual(calls, ['queryShopList', 'queryShopList']);
});

test('stdio tolerates rediscovery and refuses invalid per-request metadata without exiting', () => {
  const badVersion = {'io.modelcontextprotocol/protocolVersion': {toString: null}};
  const [one, malformed, two, list] = runStdio([init, rpc(2, 'tools/list', {_meta: badVersion}),
    {...init, id: 3}, rpc(4, 'tools/list')], {});
  assert.deepEqual(one.result, two.result);
  assert.equal(malformed.error.code, -32602);
  assert.equal(list.result.tools.length, 3);
});

test('explicit provider opt-in never passes unselected credentials or write flags', async () => {
  const source = {...fake, LIFE_CHATGPT_SERVICES: 'weather,luckin'};
  await tunnel(['doctor'], source, async (args, env) => {
    assert.deepEqual(args, ['doctor', '--explain']);
    assert.equal(env.LIFE_LUCKIN_TOKEN, source.LIFE_LUCKIN_TOKEN);
    assert.equal(env.LIFE_HOTEL_TOKEN, undefined);
    assert.equal(env.LIFE_ENABLE_WRITES, undefined);
    assert.equal(env.LIFE_USE_DSH, undefined);
    assert.doesNotMatch(env.MCP_COMMAND, /fixture-/);
    return 0;
  });
});
