// Stateless Streamable HTTP. JSON replies only, no long-lived SSE or session IDs.
import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {createGateway, legacy, modern, MAX_FRAME, parseFrame, rpcError, versionKey} from './chatgpt-rpc.mjs';

function acceptsBoth(header = '') {
  const accepted = new Set();
  for (const range of header.toLowerCase().split(',')) {
    const [media, ...params] = range.trim().split(';');
    const q = params.find(p => p.trim().startsWith('q='));
    if (!q || Number(q.split('=')[1]) > 0) accepted.add(media.trim());
  }
  return accepted.has('application/json') && accepted.has('text/event-stream');
}

function headerNameMatches(header, value) {
  if (typeof value !== 'string' || !header) return false;
  if (header.startsWith('=?base64?') && header.endsWith('?=')) {
    return header === '=?base64?' + Buffer.from(value).toString('base64') + '?=';
  }
  return header === value;
}

function validateMirrors(headers, message) {
  const version = headers['mcp-protocol-version'];
  const metaVersion = message?.params?._meta?.[versionKey];
  const needsMirrors = metaVersion !== undefined || version === modern;
  const method = message?.method;
  const name = method === 'resources/read' ? message?.params?.uri : message?.params?.name;
  const needsName = ['tools/call', 'resources/read', 'prompts/get'].includes(method);
  if ((needsMirrors && (metaVersion !== version || !version)) ||
      ((needsMirrors || 'mcp-method' in headers) && headers['mcp-method'] !== method) ||
      ((needsMirrors && needsName || 'mcp-name' in headers) && !headerNameMatches(headers['mcp-name'], name))) {
    return rpcError(message?.id, -32020, 'Header mismatch');
  }
  if (!needsMirrors && version !== undefined && !legacy.includes(version)) {
    return rpcError(message?.id, -32022, 'Unsupported protocol version', 400, {supported: [modern, ...legacy]});
  }
}

function send(res, status, body) {
  if (res.destroyed || res.writableEnded) return;
  if (body) res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.writeHead(status);
  res.end(body ? JSON.stringify(body) : undefined);
}

export function createMcpServer({token, env = process.env} = {}) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) {
    throw new Error('LIFE_HTTP_TOKEN 需要 32–256 个 base64url 字符。');
  }
  const auth = Buffer.from('Bearer ' + token);
  const dispatch = createGateway(env);
  let active = 0;

  async function handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const {headers, headersDistinct, socket} = req;
    const authority = '127.0.0.1:' + socket.localPort;
    if (socket.remoteAddress !== '127.0.0.1' || headers.host !== authority ||
        headersDistinct.host?.length !== 1 ||
        (headers.origin !== undefined && headers.origin !== 'http://' + authority)) return send(res, 403);
    if (req.url !== '/mcp') return send(res, 404);
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405);
    }
    const received = Buffer.from(headers.authorization ?? '');
    if (headersDistinct.authorization?.length !== 1 || received.length !== auth.length || !timingSafeEqual(auth, received)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="life-services"');
      return send(res, 401);
    }
    if (headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
        headers['content-encoding'] || headersDistinct['content-type']?.length !== 1) return send(res, 415);
    if (!acceptsBoth(headers.accept)) return send(res, 406);
    if (Number(headers['content-length']) > MAX_FRAME) return send(res, 413);
    if (active >= 8) return send(res, 429);
    active++;
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({destroyOnReturn: false})) {
        size += chunk.length;
        if (size > MAX_FRAME) {
          res.setHeader('Connection', 'close');
          req.resume();
          return send(res, 413);
        }
        chunks.push(chunk);
      }
      const message = parseFrame(Buffer.concat(chunks, size));
      const reply = validateMirrors(headers, message) ??
        await dispatch(message, {http: true, signal: controller.signal});
      send(res, reply.status, reply.body);
    } finally {
      active--;
    }
  }

  const server = createServer({requestTimeout: 15000, headersTimeout: 10000}, (req, res) => {
    handle(req, res).catch(() => send(res, 500));
  });
  server.maxConnections = 32;
  return server;
}
