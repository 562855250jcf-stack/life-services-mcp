import {isDeepStrictEqual} from 'node:util';

// Only a successful pickup quote, never a generic freight estimate, unlocks preparation.
function records(r) {
  const values = r.structuredContent ? [r.structuredContent] : [];
  for (const part of r.content || []) {
    if (part.type !== 'text') continue;
    try { values.push(JSON.parse(part.text)); } catch { values.push(part.text); }
  }
  return values;
}
function bad(v,depth=0) {
  if (depth>10) return true;
  if (typeof v==='string') return /失败|拒绝|未开通|无权限|未授权|无效|错误|非白名单|not authorized|error\b|denied\b|failed\b/i.test(v);
  if (!v || typeof v!=='object') return false;
  if (v.success===false || v.result===false || v.isError===true || v.error ||
      String(v.success)==='false' || String(v.result)==='false') return true;
  if (v.returnCode!=null && !['0','200','success'].includes(String(v.returnCode).toLowerCase())) return true;
  if (v.code!=null && /^(?:-[0-9]+|[45]\d\d)$/.test(String(v.code))) return true;
  for (const field of ['data','result','response']) {
    if (v[field] && typeof v[field]==='object' && bad(v[field],depth+1)) return true;
  }
  return [v.message,v.msg,v.returnMessage].some(m=>typeof m==='string' && bad(m));
}
export function businessFailure(r) {
  return !!r.isError || records(r).some(v=>bad(v));
}
function hasAmount(v,key='',depth=0) {
  if (depth>10 || v==null) return false;
  if (typeof v==='object') return Object.entries(v).some(([k,x])=>hasAmount(x,k,depth+1));
  if (typeof v==='string' && /(?:[¥￥]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*元)/u.test(v)) return true;
  return /(?:price|charge|cost|amount|fee|freight|运费|金额|报价|价格)$/i.test(key) &&
    /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(String(v).trim());
}
export function validQuote(r) {
  const values=records(r);
  return !r.isError && values.length>0 && !values.some(v=>bad(v)) && values.some(v=>hasAmount(v));
}
const normalized=k=>k.replace(/[_-]/g,'').toLowerCase();
function normalizeParams(params) {
  return new Map(Object.entries(params).map(([k,v])=>[normalized(k),v]));
}
export function matchesQuote(quoted,order) {
  const fields=normalizeParams(order);
  const quotedFields=normalizeParams(quoted);
  if (fields.size!==Object.keys(order).length || quotedFields.size!==Object.keys(quoted).length) return false;
  let matches=0;
  for (const [key,v] of quotedFields) {
    if (!fields.has(key)) {
      // Never accept dropping an explicit origin, destination, carrier or weight.
      if (/addr|address|weight|kuaidicom|^from$|^to$|^com$|^carrier$/.test(key)) return false;
      continue;
    }
    if (!isDeepStrictEqual(fields.get(key),v)) return false;
    matches++;
  }
  return matches>0;
}

// The real values remain in the in-memory payload only. Do not echo contact data in a preview.
export function previewParams(params) {
  return JSON.parse(JSON.stringify(params,(k,v)=>{
    if (/(?:address|addr|phone|mobile|contact|receiver|sender|name|tel|street|detail|sendman|recman|^from$|^to$|寄件人|收件人|地址|电话|姓名)/i.test(normalized(k))) return '[已隐藏]';
    if (typeof v==='string') return v.replace(/(1[3-9]\d)\d{4}(\d{4})/g,'$1****$2');
    return v;
  }));
}
