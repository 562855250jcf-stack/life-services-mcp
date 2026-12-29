import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {test} from 'node:test';
import {createMcpServer} from '../plugins/life-services/src/chatgpt-http.mjs';
import {Hub} from '../plugins/life-services/src/hub.mjs';

const version = '2025-11-25';
const token = 'a'.repeat(40);
const rpc = (id, method, params = {}) => ({jsonrpc: '2.0', id, method, params});
const ping = rpc(0, 'ping');
const modernVersion = '2026-07-28';
function modern(method, params = {}, protocol = modernVersion) {
  const headers = {'MCP-Protocol-Version': protocol, 'Mcp-Method': method};
  if (params.name) headers['Mcp-Name'] = params.name;
  const _meta = {
    'io.modelcontextprotocol/protocolVersion': protocol,
    'io.modelcontextprotocol/clientCapabilities': {},
    'io.modelcontextprotocol/clientInfo': {name: 'offline-test', version: '1'}
  };
  return {message: rpc('test', method, {...params, _meta}), headers};
}

async function fixture(t) {
  const server = createMcpServer({token, env: {}});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  // Keep the socket on loopback even when testing a rejected Host header.
  return (message, {method = 'POST', path = '/mcp', headers = {}, auth = true} = {}) => {
    const options = {
      host: '127.0.0.1', port, method, path, agent: false, signal: AbortSignal.timeout(5000),
      headers: {
        Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json',
        ...(auth ? {Authorization: 'Bearer ' + token} : {}), ...headers
      }
    };
    return new Promise((resolve, reject) => {
      const req = request(options, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.on('error', reject);
        res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body}));
      });
      req.on('error', reject);
      req.end(typeof message === 'string' ? message : JSON.stringify(message));
    });
  };
}

test('HTTP requires bearer authentication and never echoes credentials in challenges', async t => {
  const send = await fixture(t);
  const wrong = 'b'.repeat(40);
  for (const options of [
    {auth: false},
    {headers: {Authorization: 'Basic ' + token}},
    {headers: {Authorization: 'Bearer ' + wrong}},
    {headers: {Authorization: 'Bearer ' + token.slice(1)}}
  ]) {
    const reply = await send(ping, options);
    assert.equal(reply.status, 401);
    assert.doesNotMatch(JSON.stringify(reply), /a{39}|b{40}/);
  }
});

test('Streamable HTTP negotiates JSON, acknowledges notifications and serves independent requests', async t => {
  const send = await fixture(t);
  const init = await send(rpc(1, 'initialize', {
    protocolVersion: version, capabilities: {}, clientInfo: {name: 'offline-test', version: '1'}
  }));
  assert.equal(init.status, 200);
  assert.match(init.headers['content-type'], /^application\/json\b/i);
  assert.equal(init.headers['mcp-session-id'], undefined);
  const {result} = JSON.parse(init.body);
  assert.equal(result.protocolVersion, version);
  assert.ok(result.capabilities.tools);

  const headers = {'MCP-Protocol-Version': version, 'Content-Type': 'application/json; charset=utf-8'};
  for (const message of [{jsonrpc: '2.0', method: 'notifications/initialized'}, {jsonrpc: '2.0', id: 2, result: {}}]) {
    const reply = await send(message, {headers});
    assert.equal(reply.status, 202);
    assert.equal(reply.body, '');
  }
  const query = rpc('offline', 'tools/call', {
    name: 'life_query', arguments: {service: 'weather', action: 'weather_capabilities', params: {}}
  });
  const [pong, answer] = await Promise.all([send(ping, {headers}), send(query, {headers})]);
  assert.deepEqual(JSON.parse(pong.body), {jsonrpc: '2.0', id: 0, result: {}});
  const payload = JSON.parse(answer.body);
  assert.equal(payload.id, 'offline');
  assert.equal(payload.result.isError, false);
  assert.match(payload.result.content[0].text, /未联网/);
});

test('2026-07-28 supports discovery and offline calls without a handshake', async t => {
  const send = await fixture(t);
  const discovery = modern('server/discover');
  const reply = await send(discovery.message, discovery);
  assert.equal(reply.status, 200);
  const {result} = JSON.parse(reply.body);
  assert.equal(result.resultType, 'complete');
  assert.ok(result.supportedVersions.includes(modernVersion));
  assert.ok(result.supportedVersions.includes(version));
  assert.ok(result.capabilities.tools);
  const call = modern('tools/call', {
    name: 'life_query', arguments: {service: 'weather', action: 'weather_capabilities', params: {}}
  });
  const answer = JSON.parse((await send(call.message, call)).body).result;
  assert.equal(answer.resultType, 'complete');
  assert.equal(answer.isError, false);
  assert.match(answer.content[0].text, /未联网/);
});

test('2026-07-28 rejects missing or inconsistent metadata before running a tool', async t => {
  const run = t.mock.method(Hub.prototype, 'run');
  const send = await fixture(t);
  const params = {name: 'life_query', arguments: {service: 'weather', action: 'weather_capabilities', params: {}}};
  const {message, headers} = modern('tools/call', params);
  for (const override of [
    {'Mcp-Method': 'tools/list'}, {'Mcp-Name': 'life_services'}, {'MCP-Protocol-Version': version}
  ]) {
    const reply = await send(message, {headers: {...headers, ...override}});
    assert.equal(reply.status, 400);
    assert.equal(JSON.parse(reply.body).error.code, -32020);
  }
  const missing = await send(rpc(2, 'tools/call', params), {headers});
  assert.equal(missing.status, 400);
  assert.equal(run.mock.callCount(), 0);
});

test('2026-07-28 distinguishes unknown methods from unsupported protocol versions', async t => {
  const send = await fixture(t);
  const unknown = modern('unknown/method');
  const reply = await send(unknown.message, unknown);
  assert.equal(reply.status, 404);
  assert.equal(JSON.parse(reply.body).error.code, -32601);
  const future = modern('server/discover', {}, '2099-01-01');
  const invalid = await send(future.message, future);
  assert.equal(invalid.status, 400);
  const {error} = JSON.parse(invalid.body);
  assert.equal(error.code, -32022);
  assert.ok(error.data.supported.includes(modernVersion));
  assert.equal(error.data.requested, '2099-01-01');
});

test('HTTP tool discovery and dispatch remain read-only with local writes enabled', async t => {
  const previous = process.env.LIFE_ENABLE_WRITES;
  process.env.LIFE_ENABLE_WRITES = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.LIFE_ENABLE_WRITES;
    else process.env.LIFE_ENABLE_WRITES = previous;
  });
  const upstream = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected upstream request'));
  const send = await fixture(t);
  const {tools} = JSON.parse((await send(rpc(1, 'tools/list'))).body).result;
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['life_query', 'life_services', 'life_tools']);
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint === true));
  for (const name of ['life_prepare', 'life_confirm', 'life_discard']) {
    const reply = await send(rpc(name, 'tools/call', {name, arguments: {}}));
    const error = JSON.parse(reply.body).error;
    assert.ok([-32601, -32602].includes(error?.code), name);
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test('HTTP enforces endpoint, authority, media types and protocol version', async t => {
  const send = await fixture(t);
  for (const method of ['GET', 'DELETE']) {
    const reply = await send(undefined, {method});
    assert.equal(reply.status, 405);
    assert.match(reply.headers.allow, /\bPOST\b/);
  }
  for (const path of ['/', '/mcp/', '/mcp?value=fixture']) {
    assert.equal((await send(ping, {path})).status, 404, path);
  }
  for (const [headers, expected] of [
    [{Host: 'external.invalid'}, 403],
    [{Origin: 'https://external.invalid'}, 403],
    [{Origin: 'null'}, 403],
    [{'Content-Type': 'text/plain'}, 415],
    [{Accept: 'application/json'}, 406],
    [{Accept: 'text/event-stream'}, 406],
    [{'MCP-Protocol-Version': 'invalid'}, 400]
  ]) {
    assert.equal((await send(ping, {headers})).status, expected, JSON.stringify(headers));
  }
});

test('HTTP rejects malformed JSON, batch and oversized frames, then still answers ping', async t => {
  const send = await fixture(t);
  const invalid = await send('{"broken":"fixture-value"');
  assert.equal(invalid.status, 400);
  assert.doesNotMatch(invalid.body, /fixture-value/);
  assert.equal((await send([ping])).status, 400);
  const large = rpc(3, 'ping', {data: '字'.repeat(175000)});
  assert.equal((await send(large)).status, 413);
  assert.equal((await send(large, {headers: {'Transfer-Encoding': 'chunked'}})).status, 413);
  assert.equal((await send(ping)).status, 200);
});
