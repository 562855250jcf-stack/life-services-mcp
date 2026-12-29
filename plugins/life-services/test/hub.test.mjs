import assert from 'node:assert/strict';
import test from 'node:test';
import { Hub, tools } from '../src/hub.mjs';
import { providers, remoteOptions } from '../src/providers.mjs';

// These fixtures never load the user's profile, run a service or make a request.
const routes = {
  weather: 'weather_now', rail: 'get-tickets', amap: 'maps_direction_driving',
  didi: 'maps_direction_driving', flyai: 'search_flight', hotel: 'searchHotels',
  luckin: 'queryShopList', mcd: 'query-meals', kuaidi100: 'query_trace'
};
const text = result => result.content[0].text;
function success(result) {
  assert.equal(result.isError, false, text(result));
  return JSON.parse(text(result));
}
function denied(result) {
  assert.equal(result.isError, true);
  assert.doesNotMatch(JSON.stringify(result), /FAKE_SECRET/);
}
const entry = (name, extra = {}) => ({
  name, inputSchema: {type: 'object', properties: {city: {type: 'string'}}}, ...extra
});
const order = () => ({
  service: 'luckin', action: 'createOrder',
  params: {items: [{name: '冰美式', count: 1}], store: '示例店'},
  summary: '示例店，冰美式一杯，合计 12 元'
});
const confirmation = ({receipt, summary}) => ({receipt, summary, confirmed: true});
function setup(t, hooks = {}) {
  const state = {created: [], listed: [], calls: [], closed: [], now: 1000000};
  const hub = new Hub(p => {
    const id = p.id;
    state.created.push(id);
    return {
      async listTools() {
        state.listed.push(id);
        if (hooks.list) return hooks.list(p, state);
        return [...p.read, ...(p.write || [])].map(name => entry(name));
      },
      async callTool(action, params) {
        state.calls.push({id, action, params});
        if (hooks.call) return hooks.call(id, action, params);
        return {content: [{type:'text', text: id + '/' + action}]};
      },
      async close() { state.closed.push(id); }
    };
  }, () => state.now, hooks.writeEnabled ?? true);
  t.after(() => hub.close());
  return {state, run: (name, args) => hub.run(name, args), close: () => hub.close()};
}

test('hub routes all nine services, including same-named actions, with independent catalogs', async t => {
  const {run, state} = setup(t);
  const schema = tools.find(t => t.name === 'life_query').inputSchema;
  assert.equal(tools.find(t => t.name === 'life_query').annotations.readOnlyHint, true);
  assert.equal(tools.find(t => t.name === 'life_confirm').annotations.destructiveHint, true);
  await Promise.all(Object.entries(routes).map(async ([service, action]) => {
    assert.ok(schema.properties.service.enum.includes(service));
    const [listing, result] = await Promise.all([
      run('life_tools', {service, action}),
      run('life_query', {service, action, params:{city:'苏州'}})
    ]);
    const item = success(listing).tools[0];
    assert.equal(item.mode, 'query');
    assert.equal(item.action, action);
    assert.equal(item.inputSchema.type, 'object');
    assert.deepEqual(success(result), {service, action, text:[service + '/' + action]});
  }));
  assert.deepEqual(state.created.sort(), Object.keys(routes).sort());
  assert.deepEqual(state.listed.sort(), Object.keys(routes).sort());
  assert.equal(state.calls.length, 9);
});

test('hub rejects unknown services, cross-service actions and read/write confusion before dispatch', async t => {
  const {run, state} = setup(t);
  const query = {service:'weather', action:'weather_now', params:{}};
  for (const args of [
    {...query, service:'not_registered'}, {...query, action:'get-tickets'},
    {...query, service:'luckin', action:'createOrder'},
    {...query, service:'mcd', action:'cancel-order'},
    {...query, service:'didi', action:'taxi_create_order'},
    {...query, service:'hotel', action:'cancelOrder'},
    {...query, service:'amap', action:'taxi_estimate'},
    {...query, service:'luckin', action:'pay'},
    {...query, endpoint:'https://example.invalid/'}
  ]) denied(await run('life_query', args));
  denied(await run('life_prepare', {...query, summary:'错误操作'}));
  denied(await run('life_prepare', {...order(), action:'checkout'}));
  denied(await run('life_unregistered', {}));
  assert.deepEqual(state.created, []);
});

test('hub requires both local allowlist and live capability and refuses unsafe annotations', async t => {
  const {run, state} = setup(t, {list: async () => [
    entry('weather_now', {annotations:{destructiveHint:true}}),
    entry('weather_forecast', {annotations:{readOnlyHint:false}}),
    entry('surprise', {annotations:{readOnlyHint:true}}),
    entry('invalid/name')
  ]});
  const service = 'weather';
  const listing = success(await run('life_tools', {service})).tools;
  assert.deepEqual(listing.map(x => x.action), ['weather_now','weather_forecast','surprise']);
  assert.ok(listing.every(x => x.mode === 'disabled'));
  for (const action of ['weather_now', 'weather_forecast', 'air_quality', 'surprise']) {
    denied(await run('life_query', {service, action, params:{}}));
  }
  denied(await run('life_tools', {service, action:'air_quality'}));
  assert.deepEqual(state.calls, []);
});

test('hub validates nested fields against tool schema and refuses credential fields', async t => {
  const {run, state} = setup(t, {list: async () => [entry('weather_now', {
    inputSchema:{type:'object', required:['city'], additionalProperties:false,
      properties:{city:{type:'string', minLength:2}, days:{type:'integer', minimum:1, maximum:7}}}
  })]});
  const q = params => run('life_query', {service:'weather',action:'weather_now',params});
  for (const bad of [{}, {city:'A'}, {city:'南京',days:0}, {city:'南京',days:1.1}, {city:'南京',extra:true}]) {
    denied(await q(bad));
  }
  success(await q({city:'南京', days:2}));
  for (const key of ['Authorization','cookie','access_token','token','x-api-key','password','__proto__','constructor']) {
    denied(await run('life_prepare', {...order(), params: {items:[{[key]:'FAKE_SECRET'}]}}));
  }
  denied(await run('life_prepare', {...order(), summary:'Bearer FAKE_SECRET'}));
  assert.equal(state.calls.length, 1);
});

test('hub binds receipt to original cloned arguments, exact summary and current session', async t => {
  const {run, state} = setup(t);
  const other = setup(t);
  const request = order();
  const preview = success(await run('life_prepare', request));
  assert.equal(preview.submitted, false);
  assert.equal(preview.validSeconds, 180);
  assert.deepEqual(preview.parameters, order().params);
  request.params.items[0].count = 999;
  const confirm = confirmation(preview);
  denied(await other.run('life_confirm', confirm));
  assert.deepEqual(other.state.calls, []);
  for (const bad of [
    {...confirm, confirmed:false}, {...confirm, confirmed:'true'}, {...confirm, summary:'变更订单'},
    {...confirm, receipt:'fake'}, {...confirm, params:{}}, {...confirm, service:'hotel'}
  ]) denied(await run('life_confirm', bad));
  assert.deepEqual(state.calls, []);
  state.now += 179999;
  const both = await Promise.all([run('life_confirm', confirm), run('life_confirm', confirm)]);
  assert.equal(both.filter(r => !r.isError).length, 1);
  denied(await run('life_confirm', confirm));
  assert.deepEqual(state.calls, [{id:'luckin', action:'createOrder', params:order().params}]);
});

test('hub expires at three minutes, replaces previews and discards without submitting', async t => {
  const {run, state, close} = setup(t);
  const prepare = async () => confirmation(success(await run('life_prepare',order())));
  const expired = await prepare();
  state.now += 180000;
  denied(await run('life_confirm', expired));
  const old = await prepare();
  const next = await prepare();
  assert.notEqual(old.receipt, next.receipt);
  denied(await run('life_confirm', old));
  assert.equal((await run('life_discard', {receipt:next.receipt})).isError, false);
  denied(await run('life_confirm', next));
  const pending = await prepare();
  await close();
  denied(await run('life_confirm',pending));
  assert.deepEqual(state.calls, []);
});

test('hub consumes confirmation even when upstream times out or reports an error', async t => {
  for (const failure of ['timeout', 'isError']) {
    const {run, state} = setup(t, {call: async () => {
      if (failure === 'timeout') throw new Error('超时 FAKE_SECRET');
      return {isError:true, content:[{type:'text',text:'FAKE_SECRET'}]};
    }});
    const confirm = confirmation(success(await run('life_prepare', order())));
    const response = await run('life_confirm',confirm);
    denied(response);
    assert.match(text(response), /订单状态/);
    denied(await run('life_confirm',confirm));
    assert.equal(state.calls.length,1);
  }
});

test('hub isolates catalog failures, recovers on next user request and refreshes stale clients', async t => {
  const {run, state} = setup(t, {list: async (p, state) => {
    if (p.id === 'weather' && state.listed.length === 1) throw new Error('授权失败 FAKE_SECRET');
    return [entry(routes[p.id])];
  }});
  const weather = {service:'weather'};
  denied(await run('life_tools', weather));
  success(await run('life_tools', {service:'rail'}));
  success(await run('life_tools', weather));
  success(await run('life_tools', weather));
  state.now += 300001;
  success(await run('life_tools', weather));
  assert.deepEqual(state.closed, ['weather','weather']);
  assert.deepEqual(state.created, ['weather','rail','weather','weather']);
});

test('hub sanitizes structured and text responses and strips untrusted upstream errors', async t => {
  const {run} = setup(t, {call: async (_, __, p) => {
    if (p.fail) throw new Error('FAKE_SECRET');
    return {
      content: [
        {type:'text', text:'Bearer FAKE_SECRET https://example.invalid/?key=FAKE_SECRET&token=FAKE_SECRET'},
        {type:'text', text:JSON.stringify({password:'FAKE_SECRET', token:'FAKE_SECRET'})},
        {type:'image', data:'FAKE_SECRET'}
      ],
      structuredContent: {city:'南京', token:'FAKE_SECRET', account:[{API_KEY:'FAKE_SECRET',cookie:'FAKE_SECRET'}]}
    };
  }});
  const query = {service:'weather',action:'weather_now',params:{}};
  const result = success(await run('life_query',query));
  assert.equal(result.data.city,'南京');
  assert.doesNotMatch(JSON.stringify(result),/FAKE_SECRET/);
  denied(await run('life_query',{...query,params:{fail:true}}));
});

test('provider options pin each HTTPS endpoint, reject malformed credentials and never reuse another origin', () => {
  const amap = providers.get('amap'), coffee = providers.get('luckin'), hotel = providers.get('hotel');
  assert.equal(remoteOptions(amap,{url:amap.endpoint+'?key=test'}).url,amap.endpoint+'?key=test');
  assert.equal(remoteOptions(coffee,{endpoint:coffee.endpoint, token:'test'}).headers.Authorization, 'Bearer test');
  assert.equal(remoteOptions(hotel,{url:hotel.endpoint, headers:{Authorization:'Bearer test'}}).headers.Authorization,'Bearer test');
  for (const url of [
    coffee.endpoint+'?key=test', amap.endpoint.replace('https:', 'http:')+'?key=test',
    amap.endpoint+'?key=a&key=b', amap.endpoint+'?key=', amap.endpoint+'?key=x#bad',
    amap.endpoint.replace('//','//user:pass@')+'?key=test'
  ]) assert.throws(() => remoteOptions(amap,{url}));
  assert.throws(() => remoteOptions(coffee,{endpoint:coffee.endpoint,token:'test\r\nBad: x'}));
  assert.throws(() => remoteOptions(hotel,{url:hotel.endpoint+'?key=test',headers:{Authorization:'test'}}));
});
