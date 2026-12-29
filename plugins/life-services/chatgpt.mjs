// Dedicated single-user entry point. The existing Codex/DSH server is unchanged.
import {once} from 'node:events';
import {createGateway, MAX_FRAME, parseFrame, rpcError} from './src/chatgpt-rpc.mjs';
import {createMcpServer} from './src/chatgpt-http.mjs';

for (const key of ['CONTROL_PLANE_API_KEY', 'OPENAI_API_KEY', 'OPENAI_ADMIN_KEY', 'LIFE_USE_DSH', 'LIFE_ENABLE_WRITES']) {
  delete process.env[key];
}

async function stdio() {
  const dispatch = createGateway();
  const controller = new AbortController();
  const stop = () => { controller.abort(); process.stdin.destroy(); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  process.stdout.on('error', stop);

  let parts = [], length = 0;
  async function finishLine() {
    if (!length) return;
    const reply = length > MAX_FRAME ? rpcError(null, -32600, 'Frame too large') :
      await dispatch(parseFrame(Buffer.concat(parts, length)), {signal: controller.signal});
    parts = [];
    length = 0;
    if (reply.body && !controller.signal.aborted && !process.stdout.write(JSON.stringify(reply.body) + '\n')) {
      await once(process.stdout, 'drain');
    }
  }

  // Drop oversized lines without retaining unbounded data between newlines.
  for await (const chunk of process.stdin) {
    let start = 0;
    while (start < chunk.length && !controller.signal.aborted) {
      const end = chunk.indexOf(10, start);
      const piece = chunk.subarray(start, end < 0 ? chunk.length : end);
      length += piece.length;
      if (length <= MAX_FRAME) parts.push(piece);
      if (end < 0) break;
      await finishLine();
      start = end + 1;
    }
  }
  if (!controller.signal.aborted) await finishLine();
}

async function http() {
  const port = Number(process.env.LIFE_HTTP_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error();
  const server = createMcpServer({token: process.env.LIFE_HTTP_TOKEN});
  delete process.env.LIFE_HTTP_TOKEN;
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  console.error('Life Services (read-only) http://127.0.0.1:' + port + '/mcp');
  const stop = () => { server.close(); server.closeAllConnections(); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

try {
  const args = process.argv.slice(2);
  if (!args.length) await stdio();
  else if (args.length === 1 && args[0] === '--http') await http();
  else throw Error();
} catch {
  console.error('ChatGPT 入口启动或通信失败。检查 LIFE_CHATGPT_SERVICES，HTTP 模式还需检查 LIFE_HTTP_TOKEN 和端口。');
  process.exitCode = 1;
}
