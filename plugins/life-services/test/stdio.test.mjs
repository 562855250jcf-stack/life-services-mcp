import assert from 'node:assert/strict';
import test from 'node:test';
import { StdioClient } from '../src/stdio-client.mjs';

// Separate OS process, no fixture files, no real services or network calls.
const fixture = String.raw`
  const rl = require('node:readline').createInterface({ input: process.stdin });
  const mode = process.env.TEST_MODE;
  const write = body => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...body}) + '\r\n');
  let started = false, ready = false, pong = false, count = 0;
  rl.on('line', line => {
    const { id, method, params, result } = JSON.parse(line);
    if (method === 'initialize') {
      if (started || params.clientInfo.name !== 'life-services') process.exit(4);
      started = true;
      write({ id, result: { protocolVersion: mode === 'version' ? 'bad' : '2025-03-26',
        capabilities: {tools: {}}, serverInfo: {name: 'fixture', version: '1.0'} } });
      return;
    }
    if (method === 'notifications/initialized' && started) {
      if (id !== undefined) process.exit(5);
      ready = true;
      write({ method: 'notifications/tools/list_changed' });
      if (mode === 'ping') write({ method: 'ping', id: 'p' });
      return;
    }
    if (!ready) process.exit(6);
    if (id === 'p' && result) { pong = true; return; }
    if (mode === 'error') {
      console.error('SECRET_IN_STDERR');
      write({ id, error: {code: -32001, message: 'SECRET_IN_RPC'} });
      return;
    }
    if (mode === 'exit') process.exit(2);
    if (mode === 'oversized') { process.stdout.write('x'.repeat(4194305)); return; }
    if (mode === 'malformed') { process.stdout.write('xSECRET\n'); return; }
    if (mode === 'wrong-id') { write({ id: String(id), result: {} }); return; }
    if (mode === 'timeout') return;
    if (method === 'tools/list') {
      const tool = { name: params.cursor ? 'second' : 'first', inputSchema: {type: 'object'} };
      const nextCursor = mode === 'loop' || !params.cursor ? 'c' : undefined;
      write({ id, result: {tools: [tool], nextCursor} });
      return;
    }
    if (method !== 'tools/call') process.exit(7);
    const invocation = ++count;
    const text = params.name === 'ping_test' ? String(pong) : params.arguments.value || String(invocation);
    const body = { id, result: { content: [{type: 'text', text}], isError: false} };
    if (mode === 'split') {
      const bytes = Buffer.from(JSON.stringify({jsonrpc:'2.0',...body}) + '\n');
      const i = bytes.indexOf(Buffer.from('南')) + 1;
      process.stdout.write(bytes.subarray(0,i));
      setTimeout(() => process.stdout.write(bytes.subarray(i)), 10);
    } else setTimeout(() => write(body), params.arguments.delay || 0);
  });
`;

function client(t, mode, timeoutMs = 5000) {
  const instance = new StdioClient({
    command: process.execPath, args: ['-e', fixture], env: {TEST_MODE: mode}, timeoutMs
  });
  t.after(() => instance.close());
  return instance;
}

test('stdio shares one handshake, paginates and matches out-of-order ids', async t => {
  const api = client(t, 'ping');
  const [tools, slow, quick] = await Promise.all([
    api.listTools(), api.callTool('first', { delay: 60 }), api.callTool('second')
  ]);
  assert.deepEqual(tools.map(it => it.name), ['first', 'second']);
  assert.equal(slow.content[0].text, '1');
  assert.equal(quick.content[0].text, '2');
  assert.equal((await api.callTool('ping_test')).content[0].text, 'true');
  await api.close();
  await assert.rejects(api.listTools(), /已关闭/);
});

test('stdio handles UTF-8 split across chunks', async t => {
  const api = client(t, 'split');
  const result = await api.callTool('test', { value: '南京高铁站' });
  assert.deepEqual(result, {content: [{type: 'text', text: '南京高铁站'}], isError: false});
});

for (const [mode, expected] of [
  ['version', /协议/], ['wrong-id', /格式/], ['malformed', /格式/],
  ['oversized', /格式/], ['loop', /格式/], ['error', /拒绝/], ['exit', /中断/],
  ['timeout', /超时/]
]) {
  test('stdio rejects ' + mode + ' without leaking details', async t => {
    const api = client(t, mode, mode === 'timeout' ? 500 : 5000);
    await assert.rejects(api.listTools(), error => expected.test(error.message) && !error.message.includes('SECRET'));
  });
}

test('stdio bounds concurrency and request size, closing aborts pending requests', async t => {
  const api = client(t, 'normal');
  await assert.rejects(api.callTool('test', { value: 'x'.repeat(524288) }), /过大/);
  const pending = Promise.allSettled(Array.from({length: 8}, () => api.callTool('test', { delay: 10000 })));
  await assert.rejects(api.callTool('test'), /并发/);
  await api.close();
  assert.ok((await pending).every(item => item.status === 'rejected'));
});

test('stdio rejects shells and invalid arguments', async t => {
  assert.throws(() => new StdioClient({command: 'cmd.exe', args: ['/c', '12306.cmd']}), /配置/);
  const api = client(t, 'normal');
  await assert.rejects(api.callTool('bad name'), /参数/);
  await assert.rejects(api.callTool('run', []), /参数/);
});
