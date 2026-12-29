import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, providers } from '../src/providers.mjs';

const provider = providers.get('kuaidi100');
const endpoint = 'https://api.kuaidi100.com/mcp/streamable';
const keys = { LIFE_KUAIDI100_KEY: 'test+a&b', KUAIDI100_API_KEY: 'test-old' };

test('快递100拒绝缺失密钥、未知传输方式、相对路径和被替换的远端地址', () => {
  assert.throws(() => connect(provider, {}), /LIFE_KUAIDI100_KEY/);
  assert.throws(() => connect(provider, { ...keys, LIFE_KUAIDI100_TRANSPORT: 'ftp' }), /TRANSPORT/);
  assert.throws(() => connect(provider, {
    ...keys, LIFE_KUAIDI100_TRANSPORT: 'stdio', LIFE_KUAIDI100_ENTRY: './test.mjs'
  }), /ENTRY/);
  assert.throws(() => connect({ ...provider, endpoint: 'https://example.invalid/mcp' }, keys), /地址/);
});

test('快递100默认通过固定 Streamable HTTP 地址访问，优先采用插件密钥，兼容官方密钥', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (target, opts) => {
    const { id, method, params } = JSON.parse(opts.body);
    requests.push([String(target), opts.method, method]);
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    const result = method === 'initialize'
      ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} } }
      : { tools: [{ name: 'query_trace' }] };
    return Response.json({ jsonrpc: '2.0', id, result });
  });
  for (const [env, encoded] of [[keys, 'test%2Ba%26b'], [{ KUAIDI100_API_KEY: 'test-old' }, 'test-old']]) {
    const client = connect(provider, env);
    try {
      assert.deepEqual(await client.listTools(), [{ name: 'query_trace' }]);
    } finally {
      await client.close();
    }
    assert.deepEqual(requests.splice(0), ['initialize', 'notifications/initialized', 'tools/list']
      .map(method => [endpoint + '?key=' + encoded, 'POST', method]));
  }
});

test('快递100 stdio 传入官方密钥变量，拦截工具返回和工具描述中的密钥', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'life-kuaidi100-'));
  const entry = join(dir, 'mock.mjs');
  t.after(() => { unlinkSync(entry); rmdirSync(dir); });
  writeFileSync(entry, `
    import { createInterface } from 'node:readline';
    const key = process.env.KUAIDI100_API_KEY;
    createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) return;
      let result;
      if (method === 'initialize') {
        result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} } };
      } else if (method === 'tools/list') {
        result = { tools: [{ name: 'query_trace', inputSchema: { type: 'object' }, description: encodeURIComponent(key) }] };
      } else {
        const text = params.arguments.echo ? 'key=' + key : key === 'test+a&b' ? 'ok' : 'missing';
        result = { content: [{ type: 'text', text }] };
      }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
  `);
  const client = connect(provider, { ...keys, LIFE_KUAIDI100_TRANSPORT: 'stdio', LIFE_KUAIDI100_ENTRY: entry });
  const blocked = error => /已拦截/.test(error.message) && !error.message.includes('test');
  try {
    assert.equal((await client.callTool('query_trace', {})).content[0].text, 'ok');
    await assert.rejects(client.callTool('query_trace', { echo: true }), blocked);
    await assert.rejects(client.listTools(), blocked);
  } finally {
    await client.close();
  }
});
