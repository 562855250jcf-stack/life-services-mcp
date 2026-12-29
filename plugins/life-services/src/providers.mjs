import {readFileSync, statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {resolve, join, dirname, isAbsolute} from 'node:path';
import {HttpClient} from './http-client.mjs';
import {ExpressSseClient} from './express-sse.mjs';
import {WeatherClient} from './weather.mjs';
import {StdioClient} from './stdio-client.mjs';

const require = createRequire(import.meta.url);
const home = homedir();
const base = join(home,'.dsh');
const desktop = join(base,'profiles','desktop');
const legalName = s => typeof s === 'string' && /^[\w.-]{1,100}$/.test(s);
const configs = JSON.parse(readFileSync(new URL('../providers.json',import.meta.url),'utf8'));
export const providers = new Map();
for (const p of configs) {
  const actions = [...p.read, ...(p.write||[])];
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(p.id) || providers.has(p.id) || !legalName(p.source)
    || !actions.every(legalName) || new Set(actions).size !== actions.length
    || (Boolean(p.entry) === Boolean(p.endpoint)) || (p.entry && (isAbsolute(p.entry)||p.entry.includes('..')))
    || (!p.entry && !['key','token','header','none'].includes(p.auth))
    || !Number.isInteger(p.timeoutMs) || p.timeoutMs<500 || p.timeoutMs>120000)
    throw new Error('服务注册信息不合法');
  providers.set(p.id, p);
}

export class LifeError extends Error {}
function ensure(ok,msg='本机配置不完整或不匹配') { if (!ok) throw new LifeError(msg); }
function readFile(f) {
  ensure(statSync(f).size<=4*1024*1024);
  return readFileSync(f,'utf8').replace(/^\uFEFF/,'');
}
function profile(id) {
  const yaml = require(join(desktop,'node_modules','yaml'));
  const rows=yaml.parse(readFile(join(desktop,'cordis.patch.yml')),{logLevel:'silent',maxAliasCount:30});
  const entries=rows.filter(t=>t?.id===id && t.name==='@deepseek-ai/dsh-mcp-client');
  ensure(entries.length===1 && !entries[0].disabled,'该服务未配置或已停用');
  return entries[0].config;
}
export function remoteOptions(p, config) {
  let u;
  try { u = new URL(p.auth==='token' ? config.endpoint : config.url); } catch { throw new LifeError('缺少有效服务地址'); }
  ensure(u.protocol==='https:' && !u.username && !u.password && !u.hash &&
    u.origin+u.pathname===p.endpoint, '服务地址与登记地址不一致，已停止连接');
  const headers={};
  if (p.auth==='key') {
    ensure(u.searchParams.get('key')?.trim() && [...u.searchParams.keys()].length===1,'缺少有效的服务密钥');
  } else {
    ensure(!u.search);
    if (p.auth!=='none') {
      const v=p.auth==='token' ? config.token : config.headers?.Authorization;
      ensure(typeof v==='string' && v.trim(),'缺少登录授权');
      const bearer=v.trim().replace(/^Bearer\s+/i,'');
      ensure(/^[\x21-\x7e]+$/.test(bearer),'登录授权格式错误');
      headers.Authorization='Bearer '+bearer;
    }
  }
  return {url:u.href, headers, timeoutMs:p.timeoutMs};
}
// Extra providers can be independent of DSH. The registry holds no credential values.
export function localOptions(p,env=process.env) {
  const prefix='LIFE_'+p.id.toUpperCase()+'_';
  if (p.auth==='none') return remoteOptions(p,{url:p.endpoint});
  if (p.auth==='key') {
    const key=env[prefix+'KEY'];
    ensure(key,'缺少本地服务密钥');
    const url=new URL(p.endpoint);
    url.searchParams.set('key',key);
    return remoteOptions(p,{url:url.href});
  }
  if (p.auth==='header') return remoteOptions(p,{url:p.endpoint,headers:{Authorization:env[prefix+'TOKEN']}});
  ensure(p.auth==='token','不支持的服务授权方式');
  return remoteOptions(p,{endpoint:p.endpoint,token:env[prefix+'TOKEN']});
}
// Kuaidi100 supports three independent transports. Never fall back after a failed POST.
function expressClient(p, env) {
  const key = (env.LIFE_KUAIDI100_KEY ?? env.KUAIDI100_API_KEY ?? '').trim();
  ensure(key, '未设置 LIFE_KUAIDI100_KEY 或 KUAIDI100_API_KEY，寄件另需开通权限');
  ensure(/^[\x21-\x7e]{1,2048}$/.test(key), '快递100 Key 格式无效');
  const transport = env.LIFE_KUAIDI100_TRANSPORT || 'streamable';
  if (transport==='streamable') {
    ensure(p.endpoint==='https://api.kuaidi100.com/mcp/streamable' && p.auth==='key', '快递100地址不符');
    return new HttpClient(localOptions(p,{LIFE_KUAIDI100_KEY:key}));
  }
  if (transport==='sse') return new ExpressSseClient({key,timeoutMs:p.timeoutMs});
  ensure(transport==='stdio', 'LIFE_KUAIDI100_TRANSPORT 仅支持 streamable、sse、stdio');
  const entry=env.LIFE_KUAIDI100_ENTRY;
  ensure(entry && isAbsolute(entry) && /\.[cm]?js$/i.test(entry) && statSync(entry,{throwIfNoEntry:false})?.isFile(),
    '请将 LIFE_KUAIDI100_ENTRY 设为已安装的快递100 Node MCP 入口绝对路径');
  const client=new StdioClient({command:process.execPath,args:[entry],cwd:dirname(entry),
    env:{KUAIDI100_API_KEY:key},timeoutMs:p.timeoutMs});
  // A local provider can echo credentials in metadata just as a remote provider can.
  function checked(r) {
    const serialized=JSON.stringify(r);
    const literal=key.length<6 ? JSON.stringify(key) : JSON.stringify(key).slice(1,-1);
    ensure(!serialized.includes(literal) && (key.length<6 || !serialized.includes(encodeURIComponent(key))),
      '快递100响应包含授权信息，已拦截');
    return r;
  }
  return {
    async listTools(){return checked(await client.listTools());},
    async callTool(name,args){return checked(await client.callTool(name,args));},
    close(){return client.close();}
  };
}
// User-supplied environment settings always take priority over optional DSH reuse.
export function connect(p,env=process.env) {
  try {
    if (p.id==='kuaidi100') return expressClient(p,env);
    if (p.id==='weather' && p.source==='builtin') return new WeatherClient();
    const prefix='LIFE_'+p.id.toUpperCase()+'_';
    const reuse=env.LIFE_USE_DSH==='1' && p.source!=='local';
    if (p.entry) {
      const explicit=env[prefix+'ENTRY'];
      ensure(explicit || reuse || p.source==='local','未设置 '+prefix+'ENTRY');
      ensure(!explicit || isAbsolute(explicit),'请使用 Node 入口脚本的绝对路径');
      const entry=explicit?resolve(explicit):resolve(home,p.entry);
      ensure(/\.[cm]?js$/i.test(entry) && statSync(entry).isFile(),'未找到本机 Node 服务程序');
      if (reuse && !explicit) {
        const config=profile(p.source);
        ensure(config.transport==='stdio','本地服务类型不匹配');
        if (p.entry.endsWith('.mjs')) ensure(config.args?.length===1 && resolve(config.args[0])===entry,'服务入口与登记路径不符');
      }
      return new StdioClient({command:process.execPath,args:[entry],cwd:dirname(entry),timeoutMs:p.timeoutMs});
    }
    const variable=prefix+(p.auth==='key'?'KEY':'TOKEN');
    if (p.auth==='none' || Object.hasOwn(env,variable)) return new HttpClient(localOptions(p,env));
    ensure(reuse,'未设置 '+variable);
    const config=p.source.endsWith('.json') ? JSON.parse(readFile(join(base,p.source))) : profile(p.source);
    return new HttpClient(remoteOptions(p,config));
  } catch(e) {
    if (e instanceof LifeError) throw e;
    throw new LifeError('无法读取服务程序或可选授权，请核对配置');
  }
}
export function describe(p) {
  const builtin=p.source==='builtin';
  const r={id:p.id,name:p.title,description:p.about,via:builtin?'内置':p.entry?'本地程序':'HTTPS'};
  if(p.id==='kuaidi100') {
    const name=process.env.LIFE_KUAIDI100_TRANSPORT||'streamable';
    r.via=({streamable:'Streamable HTTP (HTTPS)',sse:'SSE (HTTPS)',stdio:'Node stdio'})[name]||'未识别';
    r.pickup='寄件需服务商对 Key 加白。报价后由用户确认，运费线下支付。';
  }
  try { connect(p); return {...r,config:builtin?'内置，实时查询需要网络':'已配置，未验证连接'}; }
  catch(e) {return {...r,config:e.message};}
}
