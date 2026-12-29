import assert from 'node:assert/strict';
import test from 'node:test';
import {Hub} from '../src/hub.mjs';
import {validQuote} from '../src/pickup.mjs';

const service = 'kuaidi100';
const queries = ['query_trace', 'auto_number', 'estimate_time', 'estimate_time_with_logistic',
  'estimate_price', 'order_price', 'query_order'];
const writes = ['create_order', 'cancel_order'];
const parcel = {send_addr:'寄件示例区', rec_addr:'收件示例区', weight:1, kuaidi_com:'shunfeng'};
const create = () => ({service, action:'create_order', params:{...parcel},
  summary:'顺丰，寄件示例区到收件示例区，文件 1 kg，明天上午取件，预计 12 元线下支付给快递员'});
const cancel = {service, action:'cancel_order', params:{order_id:'TEST-ONLY'}, summary:'取消示例取件单 TEST-ONLY，取消费 0 元'};
const confirm = ({receipt,summary}) => ({receipt,summary,confirmed:true});

function ok(r) {
  assert.equal(r.isError,false,r.content[0].text);
  return JSON.parse(r.content[0].text);
}
function rejected(r) {
  assert.equal(r.isError,true);
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE_FIXTURE/);
}

// Mock the upstream at the application boundary. No key, HTTP request, or real pickup.
function fixture(t,{enabled=true,catalog=[...queries,...writes],failure}={}) {
  let now = 1000000;
  const calls = [];
  const hub = new Hub(provider => {
    assert.equal(provider.id,service);
    return {
      async listTools() {
        return catalog.map(name => ({name,inputSchema:{type:'object'}}));
      },
      async callTool(name,params) {
        calls.push({name,params:structuredClone(params)});
        if (failure?.action===name) {
          if (failure.kind==='timeout') throw Error('timeout PRIVATE_FIXTURE');
          if (failure.kind==='rpc') return {isError:true,content:[{type:'text',text:'PRIVATE_FIXTURE'}]};
          const error = {success:false,returnCode:'403',message:'当前账号未开通'};
          if (failure.kind==='structured') return {structuredContent:error,content:[]};
          return {content:[{type:'text',text:JSON.stringify(error)}]};
        }
        const data = name==='order_price'||name==='estimate_price' ? {price:12} : {order_id:'TEST-ONLY'};
        const result = {success:true,returnCode:'200',data};
        return {structuredContent:result,content:[{type:'text',text:JSON.stringify(result)}]};
      },
      async close() {}
    };
  },()=>now,enabled);
  t.after(()=>hub.close());
  const run = (name,args) => hub.run(name,args);
  const query = (action,params={...parcel}) => run('life_query',{service,action,params});
  return {calls,run,query,quote:()=>query('order_price'),advance:ms=>{now+=ms;}};
}

test('Kuaidi100 separates seven read actions from two explicitly confirmed writes',async t=>{
  const {run,query,calls} = fixture(t,{enabled:false});
  const {tools} = ok(await run('life_tools',{service}));
  assert.deepEqual(tools.filter(x=>x.mode==='query').map(x=>x.action),queries);
  assert.deepEqual(tools.filter(x=>x.mode==='disabled').map(x=>x.action),writes);
  for(const action of writes) rejected(await query(action));
  rejected(await run('life_prepare',create()));
  rejected(await run('life_prepare',cancel));
  assert.deepEqual(calls,[]);
  for(const action of queries) assert.equal(ok(await query(action)).action,action);
  assert.deepEqual(calls.map(c=>c.name),queries);
});

test('Kuaidi100 blocks ungranted pickup operations and never treats writes as queries',async t=>{
  const {run,query,calls} = fixture(t,{catalog:[...queries,'unlisted_tool']});
  ok(await query('order_price'));
  for(const name of [...writes,'unlisted_tool']) rejected(await query(name));
  rejected(await run('life_prepare',create()));
  rejected(await run('life_prepare',cancel));
  assert.deepEqual(calls.map(c=>c.name),['order_price']);
});

test('Kuaidi100 requires a pickup quote in this session, independent of ordinary freight estimates',async t=>{
  const a=fixture(t), b=fixture(t);
  rejected(await a.run('life_prepare',create()));
  ok(await a.query('estimate_price'));
  rejected(await a.run('life_prepare',create()));
  ok(await b.quote());
  rejected(await a.run('life_prepare',create()));
  b.advance(180000);
  rejected(await b.run('life_prepare',create()));
  assert.deepEqual(a.calls.map(c=>c.name),['estimate_price']);
  assert.deepEqual(b.calls.map(c=>c.name),['order_price']);
});

test('Kuaidi100 changes to route, carrier or weight require a new pickup quote',async t=>{
  for (const patch of [{send_addr:'另一寄件区'},{rec_addr:'另一收件区'},{weight:2},{kuaidi_com:'jd'}]) {
    const {quote,run,calls}=fixture(t);
    ok(await quote());
    rejected(await run('life_prepare',{...create(),params:{...parcel,...patch}}));
    assert.deepEqual(calls.map(c=>c.name),['order_price']);
  }
});

test('Kuaidi100 confirms exactly one original pickup and rejects a replay',async t=>{
  const {quote,run,calls}=fixture(t);
  ok(await quote());
  const input=create();
  const preview=ok(await run('life_prepare',input));
  assert.equal(preview.submitted,false);
  input.params.weight=8;
  const args=confirm(preview);
  rejected(await run('life_confirm',{...args,confirmed:false}));
  rejected(await run('life_confirm',{...args,summary:'不同价格'}));
  assert.deepEqual(calls.map(c=>c.name),['order_price']);
  ok(await run('life_confirm',args));
  rejected(await run('life_confirm',args));
  assert.deepEqual(calls,[{name:'order_price',params:parcel},{name:'create_order',params:parcel}]);
});

test('Kuaidi100 cannot submit after the quote expires while waiting for user confirmation',async t=>{
  const {quote,run,calls,advance}=fixture(t);
  ok(await quote());
  advance(179000);
  const preview=ok(await run('life_prepare',create()));
  advance(1001);
  rejected(await run('life_confirm',confirm(preview)));
  assert.deepEqual(calls.map(c=>c.name),['order_price']);
});

test('Kuaidi100 cancellation needs confirmation but no quote, and discard is local',async t=>{
  const {run,calls}=fixture(t);
  const first=ok(await run('life_prepare',cancel));
  const discarded=await run('life_discard',{receipt:first.receipt});
  assert.equal(discarded.isError,false);
  rejected(await run('life_confirm',confirm(first)));
  const args=confirm(ok(await run('life_prepare',cancel)));
  assert.deepEqual(calls,[]);
  ok(await run('life_confirm',args));
  rejected(await run('life_confirm',args));
  assert.deepEqual(calls,[{name:'cancel_order',params:cancel.params}]);
});

test('Kuaidi100 failed quote cannot authorize creation, and failed creation is never replayed',async t=>{
  for(const kind of ['rpc','timeout','structured','json']) {
    const a=fixture(t,{failure:{action:'order_price',kind}});
    rejected(await a.quote());
    rejected(await a.run('life_prepare',create()));
    assert.deepEqual(a.calls.map(c=>c.name),['order_price']);
    const b=fixture(t,{failure:{action:'create_order',kind}});
    ok(await b.quote());
    const args=confirm(ok(await b.run('life_prepare',create())));
    rejected(await b.run('life_confirm',args));
    rejected(await b.run('life_confirm',args));
    assert.deepEqual(b.calls.map(c=>c.name),['order_price','create_order']);
  }
});

test('Kuaidi100 previews hide contact details and do not accept credentials',async t=>{
  const {query,quote,run,calls}=fixture(t);
  rejected(await query('query_trace',{data:{key:'PRIVATE_FIXTURE'}}));
  assert.deepEqual(calls,[]);
  ok(await quote());
  const phone='139'+'0000'+'0000';
  rejected(await run('life_prepare',{...create(),summary:'上门取件 '+phone}));
  const input=create();
  Object.assign(input.params,{rec_name:'PRIVATE_FIXTURE',send_phone:phone});
  const preview=ok(await run('life_prepare',input));
  assert.ok(!JSON.stringify(preview).includes(phone));
  assert.doesNotMatch(JSON.stringify(preview),/PRIVATE_FIXTURE/);
  assert.equal(preview.parameters.send_addr,'[已隐藏]');
  assert.equal(preview.parameters.weight,1);
});

test('Kuaidi100 repricing voids prior confirmations even when the new quote is rejected',async t=>{
  const {query,quote,run,calls}=fixture(t);
  ok(await quote());
  const args=confirm(ok(await run('life_prepare',create())));
  rejected(await query('order_price',{...parcel,sign:'PRIVATE_FIXTURE'}));
  rejected(await run('life_confirm',args));
  rejected(await run('life_prepare',create()));
  assert.deepEqual(calls.map(c=>c.name),['order_price']);
});

test('Kuaidi100 accepts an explicit price and rejects missing amounts and business errors',()=>{
  const reply=text=>({content:[{type:'text',text}]});
  assert.ok(validQuote(reply('上门取件预计 12.50 元')));
  assert.ok(!validQuote(reply('成功')));
  assert.ok(!validQuote(reply('报价失败，余额为 15 元')));
  assert.ok(!validQuote({structuredContent:{data:{success:false,price:12}}}));
  assert.ok(!validQuote({isError:true,structuredContent:{price:12}}));
});
