// Optional Windows upgrade for legacy, single-server project configurations.
import {createInterface} from 'node:readline/promises';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,renameSync,unlinkSync,existsSync,lstatSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,resolve,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {providers} from '../plugins/life-services/src/providers.mjs';

const repo=fileURLToPath(new URL('../',import.meta.url));
const entry=join(repo,'plugins','life-services','server.mjs');
const options=process.argv.slice(2);
const preview=options.includes('--preview');
const project=resolve(options.find(s=>!s.startsWith('--'))||join(repo,'..'));
const path=join(project,'.codex','config.toml');
const quote=s=>JSON.stringify(s.replaceAll('\\','/'));
const header='[mcp_servers.life.tools.life_confirm]';
const variables='env_vars = ["LIFE_KUAIDI100_KEY", "KUAIDI100_API_KEY", "LIFE_KUAIDI100_TRANSPORT", "LIFE_KUAIDI100_ENTRY"]';
function plan(source) {
  const stripped=source.replace(/^\uFEFF/,'');
  const lines=stripped.split(/\r?\n/).map(s=>s.trim()).filter(s=>s && !s.startsWith('#'));
  const updated=lines.includes('args = ['+quote(entry)+']') && lines.includes(variables);
  const sig=lines.map(s=>s.startsWith('[')?s:s.split('=')[0].trim()).join('|');
  const extra=updated?'|env_vars|env':'';
  if (sig!=='[mcp_servers.life]|command|args|cwd|startup_timeout_sec|tool_timeout_sec|enabled'+extra+'|'+header+'|approval_mode' ||
      !/^args\s*=\s*\[\s*"[^"]*[\\/]plugins[\\/]life-services[\\/]server\.mjs"\s*\]$/.test(lines[2]) ||
      !lines.includes('enabled = true') || !lines.includes('approval_mode = "prompt"') ||
      !existsSync(entry) || !providers.has('kuaidi100')) {
    throw Error('项目包含自定义设置或并非旧版生活服务。请按 docs/CODEX.md 合并，原文件已保留。');
  }
  if(updated) return source;
  const newline=source.includes('\r\n')?'\r\n':'\n';
  const settings={
    command:'command = '+quote(process.execPath), args:'args = ['+quote(entry)+']',
    cwd:'cwd = '+quote(dirname(entry)),
    [header]:[variables,'env = { LIFE_USE_DSH = "1" }','',header].join(newline)
  };
  return stripped.split(/\r?\n/).map(line=>{
    const key=line.trim().split('=')[0].trim();
    return Object.hasOwn(settings,key)?settings[key]:line;
  }).join(newline);
}
function install(source,next){
  const id=randomUUID();
  const tmp=path+'.'+id+'.tmp', backup=path+'.before-kuaidi100-'+id+'.bak';
  if(readFileSync(path,'utf8')!==source) throw Error('配置已变化，请重试。');
  writeFileSync(backup,source,{flag:'wx',mode:0o600});
  writeFileSync(tmp,next,{flag:'wx',mode:0o600});
  try {
    if(readFileSync(path,'utf8')!==source) throw Error('配置已变化，请重试。');
    renameSync(tmp,path);
  } finally {
    if(existsSync(tmp)) unlinkSync(tmp);
  }
  console.log('已备份',backup);
}
async function main(){
  if(!existsSync(path) || !lstatSync(path).isFile() || lstatSync(dirname(path)).isSymbolicLink()) {
    throw Error('请在已有独立生活服务配置的项目内使用，详见 docs/CODEX.md。');
  }
  const source=readFileSync(path,'utf8');
  const next=plan(source);
  console.log('项目配置',path,'\n新版入口',entry);
  if(preview){ console.log('检查通过，未更改配置。'); return; }
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try{
    if(source!==next){
      console.log('本项目将切换为新版生活服务，默认只读。沿用本机已有 DSH 授权，不修改 DSH。');
      if((await rl.question('输入 Y 并回车继续，其他键退出 > ')).trim().toUpperCase()!=='Y') return;
      install(source,next);
    }
    console.log('快递100模块已配置。请完全退出客户端后重新打开项目。');
    if(!process.env.LIFE_KUAIDI100_KEY && !process.env.KUAIDI100_API_KEY){
      console.log('可稍后再填。请在 Windows 用户变量中新建 LIFE_KUAIDI100_KEY，值为快递100开放平台 Key。');
      console.log('不要把值输入这个窗口。用户环境变量可被同一用户的其他程序读取。');
      if(process.platform==='win32' && (await rl.question('输入 Y 打开环境变量设置，直接回车跳过 > ')).trim().toUpperCase()==='Y'){
        const sys=join(process.env.SystemRoot,'System32');
        const result=spawnSync(join(sys,'rundll32.exe'),[join(sys,'sysdm.cpl')+',EditEnvironmentVariables']);
        if(result.error || result.status!==0) console.log('可在开始菜单搜索“编辑账户的环境变量”。');
      }
      return;
    }
    console.log('正在读取快递100工具目录，不会创建订单。');
    const result=spawnSync(process.execPath,[entry,'check','kuaidi100'],{stdio:'inherit',windowsHide:true});
    if(result.status!==0) console.log('快递100还未连通，请检查网络和 Key。');
  } finally { rl.close(); }
}
main().catch(e=>{ console.error(e.code?'无法完成操作，请检查项目路径和写入权限。':e.message); process.exitCode=1; });
