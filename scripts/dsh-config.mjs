#!/usr/bin/env node
// Print a Cordis patch, never write or echo the user's desktop profile.
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../plugins/life-services/server.mjs', import.meta.url));
const nodePath = process.execPath;
const filename = join(homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
const quote = value => JSON.stringify(value).replace(/[\u0085\u2028\u2029]/gu,
  c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

function snippet() {
  return [
    '# BEGIN life-services-mcp',
    '- insert:',
    '    - id: mcp-life',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '- id: mcp-life',
    "  name: '@deepseek-ai/dsh-mcp-client'",
    '  config:',
    '    serverName: life',
    '    transport: stdio',
    '    command: ' + quote(nodePath),
    '    args:',
    '      - ' + quote(entry),
    '    toolCallTimeoutMs: 150000',
    '    failOnStartupError: false',
    '    reconnect:',
    '      enabled: true',
    '      initialDelayMs: 1500',
    '      maxDelayMs: 30000',
    '      maxAttempts: 5',
    '# END life-services-mcp'
  ].join('\n');
}

function check() {
  // Exact checks only for our generated block, not a general-purpose YAML parser.
  let profile;
  try {
    if (statSync(filename).size > 4 * 1024 * 1024) throw Error();
    profile = readFileSync(filename, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  } catch {
    console.error('无法读取默认 DSH 桌面配置，或文件超过 4 MiB。请在 DSH 中检查当前配置。');
    return 2;
  }
  const markers = profile.match(/^# (?:BEGIN|END) life-services-mcp[ \t]*$/gm) || [];
  const names = profile.match(/^[ \t]*(?:- +)?(?:id:\s*['"]?mcp-life|serverName:\s*['"]?life)['"]?[ \t]*(?:#.*)?$/gm) || [];
  if (markers.length === 2 && names.length === 3 && ('\n' + profile + '\n').includes('\n' + snippet() + '\n')) {
    console.log('找到与本机路径一致的 life 配置片段。请在 DSH 内验证实际连接。');
    return 0;
  }
  if (markers.length || names.length) {
    console.error('检测到同名服务或不同版本的配置。请核对现有条目，避免重复添加。');
    return 2;
  }
  console.error('默认 DSH 桌面配置中未检测到 life 片段。');
  return 1;
}

function main(args) {
  if (!statSync(entry, {throwIfNoEntry:false})?.isFile()) {
    console.error('找不到 plugins/life-services/server.mjs，请保留完整仓库目录。');
    return 2;
  }
  if (!args.length) {
    console.log(snippet());
    return 0;
  }
  if (args.length === 1 && args[0] === '--check') return check();
  console.error('用法：node scripts/dsh-config.mjs [--check]');
  return 2;
}

process.exitCode = main(process.argv.slice(2));
