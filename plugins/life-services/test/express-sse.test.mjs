import test from 'node:test';
import assert from 'node:assert/strict';
import {ExpressSseClient} from '../src/express-sse.mjs';

const key='EXAMPLE_KEY+?=', session='EXAMPLE_SESSION';
function fixture(t,{endpoint='/mcp/message?sessionId='+session,handler,getStatus=200}={}) {
  let controller, cancelled=false;
  const log=[];
  const send=(data,type='message')=>{
    const bytes=Buffer.from(': heartbeat\r\nevent: '+type+'\r\ndata: '+data+'\r\n\r\n');
    for (let i=0;i<bytes.length;i+=2) controller.enqueue(bytes.subarray(i,i+2));
  };
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    const req=opts.body && JSON.parse(opts.body);
    log.push({url,opts,req});
    if (opts.method==='GET') {
      const stream=new ReadableStream({
        start(c){controller=c;if(endpoint)send(endpoint,'endpoint');},
        cancel(){cancelled=true;}
      });
      return new Response(stream,{status:getStatus, headers:{'content-type':'text/event-stream; charset=utf-8'}});
    }
    const reply=result=>send(JSON.stringify({jsonrpc:'2.0',id:req.id,result}));
    if (req.method==='initialize') reply({protocolVersion:'2024-11-05',capabilities:{tools:{}}});
    else if (req.method!=='notifications/initialized') {
      const custom=await handler?.({req,reply,send,controller});
      if (custom) return custom;
    }
    return new Response(null,{status:202});
  });
  return {log,cancelled:()=>cancelled};
}
test('legacy SSE uses a pinned HTTPS connection, handles fragments, progress, paging and simultaneous queries',async t=>{
  const server=fixture(t,{handler({req,reply,send}){
    send(JSON.stringify({jsonrpc:'2.0',method:'notifications/progress'}));
    send(JSON.stringify({jsonrpc:'2.0',id:999,result:{}}));
    if (req.method==='tools/list') reply(req.params.cursor?{tools:[{name:'estimate_price'}]}:
      {tools:[{name:'query_trace'}],nextCursor:'next'});
    else reply({content:[{type:'text',text:'运输中'}]});
  }});
  const client=new ExpressSseClient({key});
  const [tools,r]=await Promise.all([client.listTools(),client.callTool('query_trace',{number:'DEMO'})]);
  assert.deepEqual(tools.map(tool=>tool.name),['query_trace','estimate_price']);
  assert.equal(r.content[0].text,'运输中');
  const [initial,...requests]=server.log;
  const url=new URL(initial.url);
  assert.equal(url.origin+url.pathname,'https://api.kuaidi100.com/mcp/sse');
  assert.equal(url.searchParams.get('key'),key);
  assert.equal(initial.opts.redirect,'error');
  assert.equal(requests.length,5);
  for(const {url,opts} of requests) {
    assert.equal(url,'https://api.kuaidi100.com/mcp/message?sessionId='+session);
    assert.equal(opts.redirect,'error');
    assert.equal(opts.method,'POST');
  }
  await client.close();
  assert.equal(server.cancelled(),true);
  await assert.rejects(client.listTools(),/已关闭/);
});
test('legacy SSE rejects unsafe destinations and redirect responses before posting',async t=>{
  for(const endpoint of ['http://api.kuaidi100.com/mcp/message','https://elsewhere.invalid/mcp/message',
    '//elsewhere.invalid/mcp/abc','https://example@api.kuaidi100.com/mcp/message',
    '/mcp/../private','/mcp/%2e%2E/private','/other/post','/mcp/a%2f..','/mcp/message#private']) {
    const api=fixture(t,{endpoint});
    await assert.rejects(new ExpressSseClient({key}).listTools());
    assert.equal(api.log.length,1);
    assert.equal(api.cancelled(),true);
    t.mock.restoreAll();
  }
  const api=fixture(t,{getStatus:302});
  await assert.rejects(new ExpressSseClient({key}).listTools());
  assert.equal(api.log.length,1);
});
test('SSE transport never returns reflected authentication details or raw failure text',async t=>{
  for (const value of [key,encodeURIComponent(key),session]) {
    fixture(t,{handler:({reply})=>reply({tools:[{name:'safe',description:value}]})});
    await assert.rejects(new ExpressSseClient({key}).listTools(),e=>/认证信息/.test(e.message)&&!e.stack.includes('EXAMPLE'));
    t.mock.restoreAll();
  }
  fixture(t,{handler:({reply})=>reply({isError:true,content:[{type:'text',text:'INTERNAL_ONLY'}]})});
  const client=new ExpressSseClient({key});
  const result=await client.callTool('query_trace');
  assert.equal(result.isError,true);
  assert.doesNotMatch(JSON.stringify(result),/INTERNAL_ONLY/);
  await client.close();
});
test('legacy SSE never retries a failed write, closes after timeout and supports cancellation',async t=>{
  for(const handler of [()=>new Response('INTERNAL_ONLY',{status:403}),({controller})=>controller.close(),()=>{}]) {
    const server=fixture(t,{handler});
    const client=new ExpressSseClient({key,timeoutMs:120});
    await assert.rejects(client.callTool('mock_order'),e=>!e.stack.includes('INTERNAL_ONLY'));
    assert.equal(server.log.filter(x=>x.req?.method==='tools/call').length,1);
    assert.equal(server.log[0].opts.signal.aborted,true);
    t.mock.restoreAll();
  }
  const server=fixture(t,{endpoint:null});
  const client=new ExpressSseClient({key});
  const pending=assert.rejects(client.listTools(),/已关闭/);
  await new Promise(resolve=>setImmediate(resolve));
  await client.close();
  await pending;
  assert.equal(server.cancelled(),true);
  assert.throws(()=>new ExpressSseClient({key:''}));
});
