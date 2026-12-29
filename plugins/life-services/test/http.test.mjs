import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HttpClient } from '../src/http-client.mjs';

const url = 'https://mcp.example.invalid/services?key=private-url-value';
const options = { url, headers: { Authorization: 'Bearer private-header-value' } };
const ok = (req, result, headers) => Response.json({ jsonrpc: '2.0', id: req.id, result }, { headers });
function mockServer(t, handler, sessionId = 'session-value') {
  const log = [];
  t.mock.method(globalThis, 'fetch', async (target, opts) => {
    const request = opts.body ? JSON.parse(opts.body) : { method: opts.method };
    log.push({ request, target, opts });
    if (request.method === 'initialize') {
      return ok(request, { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
        sessionId ? { 'MCP-Session-Id': sessionId } : {});
    }
    if (request.method === 'notifications/initialized' || request.method === 'DELETE') {
      return new Response(null, { status: 202 });
    }
    return handler(request, opts);
  });
  return log;
}

test('地址只允许 HTTPS，禁止用户信息、片段、危险头或非支持协议', () => {
  for (const bad of ['http://example.invalid', 'https://me:secret@host.invalid', 'https://host.invalid/#private',
    'file:///tmp/client', 'https://host.invalid\\else', 'https://bad domain.invalid']) {
    assert.throws(() => new HttpClient({ url: bad }), /请检查 HTTPS/);
  }
  assert.throws(() => new HttpClient({ url, timeoutMs: -1 }));
  assert.throws(() => new HttpClient({ url, protocolVersion: 'invalid' }));
  assert.throws(() => new HttpClient({ url, headers: { 'mcp-session-id': 'sess' } }));
});

test('只握手一次，协商版本和会话，自动分页，关闭后不能继续调用', async t => {
  const log = mockServer(t, req => req.method === 'tools/call'
    ? ok(req, { content: [{ type: 'text', text: '天气' }] })
    : ok(req, req.params.cursor ? { tools: [{ name: 'b' }] } : { tools: [{ name: 'a' }], nextCursor: 'more' }));
  const client = new HttpClient(options);
  const [tools, reply] = await Promise.all([client.listTools(), client.callTool('a', { city: '南京' })]);
  assert.deepEqual(tools, [{ name: 'a' }, { name: 'b' }]);
  assert.equal(reply.content[0].text, '天气');
  await client.close();
  await client.close();
  await assert.rejects(client.listTools(), /已关闭/);
  assert.equal(log.length, 6);
  assert.equal(log[0].request.method, 'initialize');
  assert.equal(log[0].opts.headers.has('MCP-Session-Id'), false);
  assert.equal(log[1].request.method, 'notifications/initialized');
  assert.equal(log[1].request.id, undefined);
  assert.equal(log.at(-1).opts.method, 'DELETE');
  assert.deepEqual(log.find(x => x.request.method === 'tools/call').request.params, { name: 'a', arguments: { city: '南京' } });
  for (const { target, opts } of log.slice(1)) {
    assert.equal(target, url);
    assert.equal(opts.headers.get('MCP-Session-Id'), 'session-value');
    assert.equal(opts.headers.get('MCP-Protocol-Version'), '2025-03-26');
    assert.equal(opts.headers.get('Authorization'), options.headers.Authorization);
    assert.equal(opts.headers.get('Accept'), 'application/json, text/event-stream');
    assert.equal(opts.redirect, 'error');
  }
});

test('SSE 支持多行数据、中文分片、心跳、进度和长连接，在命中请求 ID 后结束', async t => {
  let cancelled = false;
  const log = mockServer(t, req => {
    const data = ': heartbeat\r\nid: 1\r\ndata:\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n' +
      'data: {"jsonrpc":"2.0","id":999,"result":{}}\n\nevent: message\r\ndata: {"jsonrpc":"2.0",\r\n' +
      'data: "id":' + req.id + ',"result":{"content":[{"type":"text","text":"苏州"}]}}\r\n\r\n';
    const bytes = Buffer.from(data);
    let index = 0;
    return new Response(new ReadableStream({
      pull(c) { if (index < bytes.length) c.enqueue(bytes.subarray(index, ++index)); },
      cancel() { cancelled = true; },
    }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
  }, null);
  const client = new HttpClient(options);
  const reply = await client.callTool('search');
  assert.equal(reply.content[0].text, '苏州');
  assert.equal(cancelled, true);
  await client.close();
  assert.equal(log.length, 3);
});

test('404 会话失效不重试写入，只在新请求重新握手', async t => {
  const log = mockServer(t, req => req.method === 'tools/call' ? new Response('private', { status: 404 }) : ok(req, { tools: [] }));
  const client = new HttpClient(options);
  await assert.rejects(client.callTool('order'), /会话已失效/);
  assert.equal(log.length, 3);
  assert.deepEqual(await client.listTools(), []);
  assert.equal(log.filter(x => x.request.method === 'initialize').length, 2);
  assert.equal(log.filter(x => x.request.method === 'tools/call').length, 1);
  await client.close();
});

test('拒绝分页循环、过大响应、错误 ID、会话变化和反射凭据，错误不含正文或请求信息', async t => {
  const handlers = [
    req => ok(req, { tools: [], nextCursor: 'repeat' }), req => ok(req, { tools: [], nextCursor: 'repeat' }),
    req => ok(req, { tools: [] }, { 'Content-Length': '9999999' }),
    req => ok(req, { tools: [], extra: 'x'.repeat(4194304) }),
    req => ok({ id: req.id + 1 }, { tools: [] }),
    req => ok(req, { tools: [] }, { 'Mcp-Session-Id': 'other' }),
    req => ok(req, { tools: [{ name: 'private-header-value' }] }),
    req => ok(req, { tools: [{ name: 'private-url-value' }] }),
    () => new Response('private', { status: 403 }),
    () => new Response('private', { status: 302 }),
    () => { throw new Error('private'); },
    req => Response.json({ jsonrpc: '2.0', id: req.id, error: { code: -1, message: 'private' } }),
    req => ok(req, { isError: true, content: [{ type: 'text', text: 'private' }] }),
  ];
  mockServer(t, req => handlers.shift()(req));
  const client = new HttpClient(options);
  for (const expected of [/分页/, /上限/, /上限/, /协议数据/, /会话/, /认证信息/, /认证信息/, /授权/, /不可用/, /连接失败/, /拒绝/]) {
    await assert.rejects(client.listTools(), e => expected.test(e.message) && !e.stack.includes('private'));
  }
  const failed = await client.callTool('lookup');
  assert.equal(failed.isError, true);
  assert.doesNotMatch(JSON.stringify(failed), /private/);
  assert.equal(handlers.length, 0);
  await client.close();
});

test('限制并发，超时与关闭均中止请求', async t => {
  const log = mockServer(t, (req, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => reject(new Error('private')), { once: true });
  }));
  const client = new HttpClient({ ...options, timeoutMs: 30 });
  const first = Promise.all(Array.from({ length: 4 }, () => assert.rejects(client.listTools(), /超时或取消/)));
  await assert.rejects(client.callTool('query'), /并发/);
  await first;
  const last = assert.rejects(client.callTool('query'), /超时或取消/);
  await new Promise(resolve => setImmediate(resolve));
  await client.close();
  await last;
  assert.equal(log.filter(x => x.opts.signal.aborted).length, 5);
});

test('SSE 在发出响应头后停滞仍受超时保护', async t => {
  let cancelled = false;
  mockServer(t, () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from(': waiting\n\n')); },
    cancel() { cancelled = true; },
  }), { headers: { 'content-type': 'text/event-stream' } }));
  const client = new HttpClient({ ...options, timeoutMs: 30 });
  await assert.rejects(client.listTools(), /超时或取消/);
  assert.equal(cancelled, true);
  await client.close();
});
