// Minimal MCP Streamable HTTP transport. Never replay a POST, even on session loss.
const VERSIONS = new Set(['2025-03-26', '2025-06-18', '2025-11-25']);
const MAX_BYTES = 4 * 1024 * 1024;
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
class TransportError extends Error {}
function check(ok, message = '远端服务返回的协议数据无效') {
  if (!ok) throw new TransportError(message);
}

function unpack(frame, id, sse) {
  let rpc;
  try { rpc = JSON.parse(frame); } catch { throw new TransportError('远端服务响应格式无效'); }
  check(object(rpc) && rpc.jsonrpc === '2.0');
  if (sse && (rpc.method !== undefined || rpc.id !== id)) return;
  check(rpc.id === id && rpc.method === undefined);
  check(!Object.hasOwn(rpc, 'error'), '远端服务拒绝了该请求');
  check(object(rpc.result));
  return rpc.result;
}

async function readReply(response, id, budget, signal) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const sse = type === 'text/event-stream';
  check(response.body && (sse || type === 'application/json'), '远端服务响应类型无效');
  check(Number(response.headers.get('content-length')) <= budget.left, '远端响应超过大小上限');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let pending = '', event = [];
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (!done) {
        budget.left -= value.byteLength;
        check(budget.left >= 0, '远端响应超过大小上限');
      }
      pending += decoder.decode(value, { stream: !done });
      if (!sse) {
        if (done) return unpack(pending, id, false);
        continue;
      }
      // A CRLF separator and a multibyte UTF-8 character can both cross chunks.
      const trailingCR = !done && pending.endsWith('\r');
      const lines = (trailingCR ? pending.slice(0, -1) : pending).split(/\r\n|[\r\n]/);
      pending = done ? '' : lines.pop() + (trailingCR ? '\r' : '');
      if (done) lines.push('');
      for (const line of lines) {
        if (line.startsWith('data:')) event.push(line.slice(5).replace(/^ /, ''));
        if (line === '' && event.length) {
          const data = event.join('\n');
          event = [];
          if (!data.trim()) continue;
          const result = unpack(data, id, true);
          if (result) return result;
        }
      }
      check(!done, '远端服务在返回结果前断开');
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

export class HttpClient {
  #url; #headers; #timeout; #preferred; #secrets;
  #nextId = 1;
  #session;
  #closed = false;
  #active = new Set();
  #operations = 0;

  constructor({ url, headers = {}, timeoutMs = 30000, protocolVersion = '2025-06-18' } = {}) {
    try {
      check(typeof url === 'string' && /^https:\/\/[^/\s\\]/i.test(url) && !/[\s\\#]/.test(url));
      this.#url = new URL(url);
      check(this.#url.protocol === 'https:' && !this.#url.username && !this.#url.password);
      check(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 300000);
      check(VERSIONS.has(protocolVersion));
      this.#timeout = timeoutMs;
      this.#preferred = protocolVersion;
      this.#headers = new Headers(headers);
      this.#secrets = new Set();
      for (const [key, value] of this.#url.searchParams) {
        if (/key|token|secret|auth|sign|credential/i.test(key)) this.#secrets.add(value);
      }
      for (const [key, value] of this.#headers) {
        check(!/^(?:host|connection|transfer-encoding|content-length|mcp-session-id|mcp-protocol-version|proxy-authorization)$/i.test(key));
        if (/key|token|secret|auth|cookie|sign|credential/i.test(key)) {
          this.#secrets.add(value.replace(/^(?:Bearer|Basic)\s+/i, ''));
        }
      }
      this.#headers.set('Accept', 'application/json, text/event-stream');
      this.#headers.set('Content-Type', 'application/json');
    } catch {
      throw new TransportError('请检查 HTTPS 服务地址、请求头、超时与协议版本');
    }
  }

  async #exchange(session, method, params, budget = { left: MAX_BYTES }) {
    const ending = method === 'DELETE';
    check(ending || !this.#closed, '远端连接已关闭');
    const headers = new Headers(this.#headers);
    if (session.id) headers.set('Mcp-Session-Id', session.id);
    if (session.version) headers.set('MCP-Protocol-Version', session.version);
    const id = method === 'notifications/initialized' ? undefined : this.#nextId++;
    const controller = new AbortController();
    this.#active.add(controller);
    const timeout = ending ? Math.min(this.#timeout, 1500) : budget.until ? budget.until - Date.now() : this.#timeout;
    if (timeout <= 0) {
      this.#active.delete(controller);
      throw new TransportError('远端请求已超时或取消');
    }
    const timer = setTimeout(() => controller.abort(), timeout);
    let response;
    try {
      const body = ending ? undefined : JSON.stringify({ jsonrpc: '2.0', id, method, params });
      check(ending || Buffer.byteLength(body) <= MAX_BYTES, '远端请求超过大小上限');
      response = await fetch(this.#url.href, {
        method: ending ? 'DELETE' : 'POST', body, headers, signal: controller.signal,
        redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
      });
      check(!response.redirected, '远端服务重定向已拦截');
      if (ending) return;
      if (response.status === 404 && session.id) {
        if (this.#session === session) this.#session = undefined;
        throw new TransportError('远端会话已失效，本次请求未重试');
      }
      check(![401, 403].includes(response.status), '远端服务授权失败，请检查登录或密钥');
      check(response.status !== 429, '远端服务请求频率受限');
      check(response.ok, '远端服务暂时不可用');
      const sid = response.headers.get('mcp-session-id');
      if (sid !== null) {
        check(/^[\x21-\x7e]{1,1024}$/.test(sid));
        if (method === 'initialize') session.id = sid;
        else check(sid === session.id, '远端服务会话不匹配');
      }
      if (id === undefined) return;
      const reply = await readReply(response, id, budget, controller.signal);
      if (method !== 'initialize') {
        // Refuse to pass reflected credentials through tool metadata or results.
        const encoded = JSON.stringify(reply);
        for (const secret of [...this.#secrets, session.id]) {
          if (!secret) continue;
          if (secret.length < 6) {
            check(!encoded.includes(JSON.stringify(secret)), '已拦截含认证信息的远端响应');
            continue;
          }
          check(!encoded.includes(JSON.stringify(secret).slice(1, -1)) &&
            !encoded.includes(encodeURIComponent(secret)), '已拦截含认证信息的远端响应');
        }
      }
      return reply;
    } catch (err) {
      if (err instanceof TransportError) throw err;
      if (['EAI_AGAIN','ENOTFOUND'].includes(err?.cause?.code)) throw new TransportError('服务域名无法解析');
      throw new TransportError(controller.signal.aborted ? '远端请求已超时或取消' : '远端服务连接失败');
    } finally {
      clearTimeout(timer);
      this.#active.delete(controller);
      if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
    }
  }

  async #initialize(session) {
    const reply = await this.#exchange(session, 'initialize', {
      protocolVersion: this.#preferred, capabilities: {},
      clientInfo: { name: 'life-services', version: '1.1.0' },
    });
    check(VERSIONS.has(reply.protocolVersion), '远端 MCP 协议版本不兼容');
    session.version = reply.protocolVersion;
    await this.#exchange(session, 'notifications/initialized');
  }

  async #run(action) {
    check(!this.#closed, '远端连接已关闭');
    check(this.#operations < 4, '远端服务并发请求已达上限');
    this.#operations++;
    try {
      if (!this.#session) {
        const session = this.#session = {};
        session.ready = this.#initialize(session).catch(error => {
          if (this.#session === session) this.#session = undefined;
          throw error;
        });
      }
      const session = this.#session;
      await session.ready;
      return await action(session);
    } finally {
      this.#operations--;
    }
  }

  async listTools() {
    return this.#run(async session => {
      const tools = [], cursors = new Set(), names = new Set();
      const budget = { left: MAX_BYTES, until: Date.now() + this.#timeout };
      let cursor;
      do {
        check(cursors.size < 32, '工具列表分页过多');
        const page = await this.#exchange(session, 'tools/list', { cursor }, budget);
        check(Array.isArray(page.tools) && page.tools.length + tools.length <= 1024);
        for (const tool of page.tools) {
          check(typeof tool?.name === 'string' && tool.name.length && !names.has(tool.name));
          names.add(tool.name);
          tools.push(tool);
        }
        cursor = page.nextCursor;
        if (cursor == null || cursor === '') break;
        check(typeof cursor === 'string' && cursor.length <= 8192 && !cursors.has(cursor), '工具列表分页异常');
        cursors.add(cursor);
      } while (true);
      return tools;
    });
  }

  async callTool(name, args = {}) {
    check(typeof name === 'string' && name.length && object(args), '工具名称或参数格式无效');
    return this.#run(async session => {
      const result = await this.#exchange(session, 'tools/call', { name, arguments: args });
      check(Array.isArray(result.content));
      if (result.isError) return { isError: true, content: [{ type: 'text', text: '远端工具执行失败，请核对参数和业务状态' }] };
      return result;
    });
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const controller of this.#active) controller.abort();
    const session = this.#session;
    this.#session = undefined;
    if (session?.id) await this.#exchange(session, 'DELETE').catch(() => {});
  }
}
