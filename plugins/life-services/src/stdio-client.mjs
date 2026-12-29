import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import { TextDecoder } from 'node:util';

const MAX_FRAME = 4 * 1024 * 1024;
const MAX_REQUEST = 512 * 1024;
const VERSIONS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
const DEFAULT_ENV = new Set((
  'PATH PATHEXT SYSTEMROOT WINDIR HOMEDRIVE HOMEPATH USERPROFILE HOME APPDATA LOCALAPPDATA ' +
  'TMP TEMP TMPDIR LANG LC_ALL TZ HTTP_PROXY HTTPS_PROXY NO_PROXY NODE_EXTRA_CA_CERTS'
).split(' '));
const decoder = new TextDecoder('utf-8', { fatal: true });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const toolName = name => typeof name === 'string' && /^[a-z0-9_.-]{1,128}$/i.test(name);
const invalid = () => new Error('本地服务响应格式异常。');

function encode(message) {
  let data;
  try { data = JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'; }
  catch { throw new Error('本地请求无法编码。'); }
  if (Buffer.byteLength(data) > MAX_REQUEST) throw new Error('本地请求过大。');
  return data;
}

// A failed transport invalidates its outstanding calls. Never replay a request.
function stop(c, error, graceful = false) {
  if (c.failure) return;
  c.failure = error;
  for (const pending of c.pending.values()) {
    clearTimeout(pending.timer);
    pending.reject(error);
  }
  c.pending.clear();
  const child = c.child;
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (graceful) child.stdin.end();
  else child.kill();
  const force = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }, 400);
  force.unref();
  c.done.then(() => clearTimeout(force));
}

function receive(c, msg) {
  if (!object(msg) || msg.jsonrpc !== '2.0') throw invalid();
  if (typeof msg.method === 'string') {
    if ('result' in msg || 'error' in msg) throw invalid();
    if (!('id' in msg)) return; // Notifications need no reply.
    if (!Number.isSafeInteger(msg.id) && !(typeof msg.id === 'string' && msg.id.length <= 128)) throw invalid();
    const reply = msg.method === 'ping' ? { result: {} } :
      { error: { code: -32601, message: 'Method not found' } };
    if (c.child.stdin.writableLength > MAX_REQUEST) throw invalid();
    c.child.stdin.write(encode({ id: msg.id, ...reply }));
    return;
  }
  const pending = c.pending.get(msg.id);
  if (!pending || ('error' in msg) === ('result' in msg)) throw invalid();
  if ('error' in msg ? !object(msg.error) : !object(msg.result)) throw invalid();
  clearTimeout(pending.timer);
  c.pending.delete(msg.id);
  if ('error' in msg) pending.reject(new Error('本地服务拒绝了请求。'));
  else pending.resolve(msg.result);
}

function start(options) {
  let child;
  try {
    child = spawn(options.command, options.args, {
      cwd: options.cwd, env: options.env, windowsHide: true, shell: false,
      stdio: ['pipe', 'pipe', 'ignore']
    });
  } catch { throw new Error('无法启动本地服务。'); }
  const c = { child, pending: new Map(), seq: 0 };
  c.done = new Promise(resolve => child.once('close', resolve));
  const disconnected = () => stop(c, new Error('本地服务连接中断。'));
  child.once('close', disconnected);
  child.on('error', disconnected);
  child.stdin.on('error', disconnected);
  child.stdout.on('error', disconnected);
  child.stdout.once('end', disconnected);
  // Split bytes, not strings, so a multibyte character can cross a pipe chunk.
  let parts = [], size = 0;
  child.stdout.on('data', chunk => {
    if (c.failure) return;
    try {
      let from = 0;
      while (from < chunk.length) {
        const lf = chunk.indexOf(10, from);
        const part = chunk.subarray(from, lf === -1 ? chunk.length : lf);
        size += part.length;
        if (size > MAX_FRAME) throw invalid();
        parts.push(part);
        if (lf === -1) break;
        const line = decoder.decode(Buffer.concat(parts, size)).trim();
        parts = [];
        size = 0;
        if (line) receive(c, JSON.parse(line));
        from = lf + 1;
      }
    } catch { stop(c, invalid()); }
  });
  return c;
}

function request(c, method, params, timeout) {
  if (c.failure) throw c.failure;
  const id = ++c.seq;
  const data = encode({ id, method, params });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => stop(c, new Error('本地服务超时，请核实执行结果。')), timeout);
    c.pending.set(id, { resolve, reject, timer });
    try { c.child.stdin.write(data); }
    catch { stop(c, new Error('无法向本地服务发送请求。')); }
  });
}

async function initialize(c, options) {
  const result = await request(c, 'initialize', {
    protocolVersion: options.protocolVersion, capabilities: {},
    clientInfo: { name: 'life-services', version: '1.1.0' }
  }, options.timeoutMs);
  if (!VERSIONS.has(result.protocolVersion) || !object(result.capabilities?.tools)) {
    throw new Error('本地服务不支持所需的 MCP 工具协议。');
  }
  if (c.failure) throw c.failure;
  c.child.stdin.write(encode({ method: 'notifications/initialized' }));
  return c;
}

export class StdioClient {
  #options;
  #connection;
  #closed = false;
  #active = 0;

  constructor({ command, args = [], cwd, env = {}, timeoutMs = 30000, protocolVersion = '2025-11-25' }) {
    if (typeof command !== 'string' || !/^node(?:\.exe)?$/i.test(basename(command)) ||
        !Array.isArray(args) || !args.every(arg => typeof arg === 'string') ||
        !object(env) || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 600000 ||
        !VERSIONS.has(protocolVersion)) throw new Error('本地服务启动配置无效。');
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => DEFAULT_ENV.has(k.toUpperCase())));
    this.#options = { command, args: [...args], cwd, env: { ...base, ...env }, timeoutMs, protocolVersion };
  }

  async #run(fn) {
    if (this.#closed) throw new Error('本地客户端已关闭。');
    if (this.#active >= 8) throw new Error('本地服务并发请求过多。');
    this.#active++;
    try {
      if (!this.#connection || this.#connection.failure) {
        const c = this.#connection = start(this.#options);
        c.ready = initialize(c, this.#options).catch(error => {
          stop(c, error);
          throw error;
        });
      }
      const c = await this.#connection.ready;
      return await fn(c, this.#options.timeoutMs);
    } finally { this.#active--; }
  }

  async listTools() {
    return this.#run(async (c, timeout) => {
      const tools = [], names = new Set(), cursors = new Set();
      const deadline = Date.now() + timeout;
      let cursor, bytes = 0;
      for (let page = 0; page < 32; page++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('本地工具目录查询超时。');
        const data = await request(c, 'tools/list', cursor ? { cursor } : {}, remaining);
        bytes += Buffer.byteLength(JSON.stringify(data));
        if (!Array.isArray(data.tools) || tools.length + data.tools.length > 1024 || bytes > MAX_FRAME) throw invalid();
        for (const item of data.tools) {
          if (!object(item) || !toolName(item.name) || names.has(item.name) || !object(item.inputSchema)) throw invalid();
          tools.push(item);
          names.add(item.name);
        }
        cursor = data.nextCursor;
        if (cursor === undefined || cursor === null || cursor === '') return tools;
        if (typeof cursor !== 'string' || cursor.length > 4096 || cursors.has(cursor)) throw invalid();
        cursors.add(cursor);
      }
      throw new Error('本地工具目录分页过多。');
    });
  }

  async callTool(name, args = {}) {
    if (!toolName(name) || !object(args)) throw new Error('工具名称或参数无效。');
    return this.#run(async (c, timeout) => {
      const result = await request(c, 'tools/call', { name, arguments: args }, timeout);
      if (!Array.isArray(result.content) || result.content.some(x => !object(x) || typeof x.type !== 'string' ||
          (x.type === 'text' && typeof x.text !== 'string')) ||
          ('isError' in result && typeof result.isError !== 'boolean')) throw invalid();
      return result;
    });
  }

  async close() {
    this.#closed = true;
    const c = this.#connection;
    if (!c) return;
    stop(c, new Error('本地客户端已关闭。'), true);
    await c.done;
  }
}
