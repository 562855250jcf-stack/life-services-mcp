// Legacy MCP over HTTPS + SSE. The initial GET supplies the POST endpoint.
// Never follow a redirect, replay a request, or send credentials to a second origin.
const ORIGIN = 'https://api.kuaidi100.com';
const VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const LIMIT = 4 * 1024 * 1024;
const options = {redirect:'error', credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer'};
const object = v => !!v && typeof v==='object' && !Array.isArray(v);
const validName = v => typeof v==='string' && /^[\w.-]{1,128}$/.test(v);
class SseError extends Error {}
function check(ok, message='快递100 SSE 协议响应无效') {
  if (!ok) throw new SseError(message);
}
function sanitized(e) {
  if (e instanceof SseError) return e;
  return new SseError('快递100 SSE 连接失败');
}
function status(response) {
  check(!response.redirected, '快递100 SSE 拒绝重定向');
  check(![401,403].includes(response.status), '快递100授权失败');
  check(response.status!==429, '快递100请求频率受限');
  check(response.ok, '快递100 SSE 连接异常');
}
function endpoint(s, text) {
  check(!s.url && text.length<=8192 && !/[\s\\#]/.test(text));
  // Reject dot segments before URL normalization, including encoded path separators.
  const path = text.split('?')[0];
  check(!path.includes('%') && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(path));
  const url = new URL(text, ORIGIN+'/mcp/sse');
  check(url.origin===ORIGIN && !url.username && !url.password &&
    /^\/mcp\/[\w.-]+(?:\/[\w.-]+)*\/?$/.test(url.pathname), '快递100 SSE 消息地址不受信任');
  for (const value of url.searchParams.values()) if (value) s.secrets.add(value);
  for (const segment of url.pathname.split('/').slice(2)) {
    if (segment && !/^(?:messages?|post|sse)$/i.test(segment)) s.secrets.add(segment);
  }
  s.url=url.href;
  s.connected();
}
function stop(s,reason) {
  if (s.failure) return;
  s.failure=sanitized(reason);
  s.abort.abort();
  s.reject(s.failure);
  for (const waiter of s.pending.values()) waiter.reject(s.failure);
  s.pending.clear();
}
async function post(s,message) {
  if (s.failure) throw s.failure;
  const body=JSON.stringify({jsonrpc:'2.0', ...message});
  check(Buffer.byteLength(body)<=LIMIT, '快递100请求过大');
  const response=await fetch(s.url, {...options,method:'POST',signal:s.abort.signal,
    headers:{'Content-Type':'application/json', Accept:'application/json'},body});
  try {status(response);} finally {void response.body?.cancel().catch(()=>{});}
}
function receive(s, type, data) {
  if (type==='endpoint') return endpoint(s,data);
  if ((type && type!=='message') || !data.trim()) return;
  const msg=JSON.parse(data);
  check(s.url && object(msg) && msg.jsonrpc==='2.0');
  if (typeof msg.method==='string') {
    if (!Object.hasOwn(msg,'id')) return;
    check(Number.isSafeInteger(msg.id) || (typeof msg.id==='string' && msg.id.length<=128));
    check(!s.replying);
    s.replying=true;
    const payload=msg.method==='ping'?{result:{}}:{error:{code:-32601,message:'Method not found'}};
    post(s,{id:msg.id,...payload}).then(()=>{s.replying=false;},e=>stop(s,e));
    return;
  }
  const waiter=s.pending.get(msg.id);
  if (!waiter) return;
  check(!Object.hasOwn(msg,'error'),'快递100拒绝了请求');
  check(object(msg.result));
  const serialized=JSON.stringify(msg.result);
  for (const value of s.secrets) {
    const escaped=JSON.stringify(value).slice(1,-1);
    check(!serialized.includes(escaped) && !serialized.includes(encodeURIComponent(value)),
      '快递100响应含有认证信息，已拦截');
  }
  s.pending.delete(msg.id);
  waiter.resolve(msg.result);
}
async function pump(s,url) {
  const response=await fetch(url,{...options,method:'GET',signal:s.abort.signal,headers:{Accept:'text/event-stream'}});
  try {
    status(response);
    check(response.body && response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='text/event-stream');
  } catch(e) {
    void response.body?.cancel().catch(()=>{});
    throw e;
  }
  const reader=response.body.getReader();
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  s.abort.signal.addEventListener('abort',cancel,{once:true});
  const decoder=new TextDecoder('utf8',{fatal:true});
  let buffer='', data=[], type='', size=0;
  try {
    while (!s.failure) {
      const {done,value}=await reader.read();
      check(!done, '快递100 SSE 连接已断开');
      buffer+=decoder.decode(value,{stream:true});
      const lastCR=buffer.endsWith('\r');
      const lines=(lastCR?buffer.slice(0,-1):buffer).split(/\r\n|[\r\n]/);
      buffer=lines.pop()+(lastCR?'\r':'');
      check(buffer.length<=LIMIT);
      for (const line of lines) {
        size+=Buffer.byteLength(line)+1;
        check(size<=LIMIT,'快递100 SSE 事件过大');
        if (line==='') {
          if (data.length) receive(s,type,data.join('\n'));
          data=[]; type=''; size=0;
        } else if (line.startsWith('event:')) type=line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /,''));
        else if (line==='data') data.push('');
      }
    }
  } finally {
    s.abort.signal.removeEventListener('abort',cancel);
    cancel();
  }
}
async function rpc(s,method,params) {
  if (s.failure) throw s.failure;
  const id=++s.seq;
  const reply=new Promise((resolve,reject)=>s.pending.set(id,{resolve,reject}));
  const [,result]=await Promise.all([post(s,{id,method,params}),reply]);
  return result;
}
function open(key) {
  const s={pending:new Map(),abort:new AbortController(),seq:0,secrets:new Set([key])};
  const url=new URL('/mcp/sse',ORIGIN);
  url.searchParams.set('key',key);
  const connected=new Promise((resolve,reject)=>{s.connected=resolve; s.reject=reject;});
  s.ready=connected.then(async()=>{
    const init=await rpc(s,'initialize',{protocolVersion:'2024-11-05',capabilities:{},
      clientInfo:{name:'life-services',version:'1.1.0'}});
    check(VERSIONS.has(init.protocolVersion),'快递100 SSE 协议版本不支持');
    await post(s,{method:'notifications/initialized'});
  });
  pump(s,url.href).catch(e=>stop(s,e));
  return s;
}
export class ExpressSseClient {
  #key; #timeout; #session; #closed=false; #active=0;
  constructor({key,timeoutMs=30000}={}) {
    check(typeof key==='string' && /^[\x21-\x7e]{1,2048}$/.test(key),'快递100 Key 格式无效');
    check(Number.isSafeInteger(timeoutMs) && timeoutMs>0,'快递100超时设置无效');
    this.#key=key;
    this.#timeout=Math.min(30000,timeoutMs);
  }
  async #run(fn) {
    check(!this.#closed,'快递100 SSE 已关闭');
    check(this.#active<4,'快递100 SSE 并发超限');
    if (!this.#session || this.#session.failure) this.#session=open(this.#key);
    const s=this.#session;
    this.#active++;
    const timer=setTimeout(()=>stop(s,new SseError('快递100 SSE 请求超时')),this.#timeout);
    let fail;
    const stopped=new Promise((_,reject)=>{
      fail=()=>reject(s.failure);
      s.abort.signal.addEventListener('abort',fail,{once:true});
    });
    try {
      return await Promise.race([s.ready.then(()=>fn(s)),stopped]);
    } catch(e) {
      stop(s,e);
      throw s.failure;
    } finally {
      clearTimeout(timer);
      s.abort.signal.removeEventListener('abort',fail);
      this.#active--;
    }
  }
  async listTools() {
    return this.#run(async s=>{
      const tools=[], cursors=new Set(), names=new Set();
      let cursor,bytes=0;
      for (let i=0;i<32;i++) {
        const page=await rpc(s,'tools/list',cursor?{cursor}:{});
        bytes+=Buffer.byteLength(JSON.stringify(page));
        check(bytes<=LIMIT && Array.isArray(page.tools) && tools.length+page.tools.length<=1024);
        for (const t of page.tools) {
          check(object(t) && validName(t.name) && !names.has(t.name));
          names.add(t.name); tools.push(t);
        }
        cursor=page.nextCursor;
        if (cursor==null || cursor==='') return tools;
        check(typeof cursor==='string' && cursor.length<=8192 && !cursors.has(cursor));
        cursors.add(cursor);
      }
      throw new SseError('快递100工具目录分页过多');
    });
  }
  async callTool(name,args={}) {
    check(validName(name) && object(args),'快递100工具参数无效');
    return this.#run(async s=>{
      const r=await rpc(s,'tools/call',{name,arguments:args});
      check(Array.isArray(r.content));
      if (r.isError) return {isError:true,content:[{type:'text',text:'快递100未确认操作成功，请先核查状态。'}]};
      return r;
    });
  }
  async close() {
    this.#closed=true;
    if (this.#session) stop(this.#session,new SseError('快递100 SSE 已关闭'));
  }
}
