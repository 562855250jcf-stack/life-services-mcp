// Use tunnel-client's documented environment configuration. Do not create tunnels,
// save profiles, log credentials or pass secret values as command arguments.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createMcpServer} from '../plugins/life-services/src/chatgpt-http.mjs';
import {services} from '../plugins/life-services/src/chatgpt-rpc.mjs';

const entry = fileURLToPath(new URL('../plugins/life-services/chatgpt.mjs', import.meta.url));
const systemKeys = new Set(('PATH PATHEXT SYSTEMROOT WINDIR HOMEDRIVE HOMEPATH USERPROFILE HOME APPDATA LOCALAPPDATA ' +
  'TMP TEMP TMPDIR LANG LC_ALL TZ SSL_CERT_FILE SSL_CERT_DIR NODE_EXTRA_CA_CERTS').split(' '));

function quoted(path) {
  if (/[\r\n]/.test(path)) throw Error();
  // tunnel-client tokenizes a command string, without a shell, on all platforms.
  return '"' + path.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
}

async function launch(args, env) {
  const child = spawn('tunnel-client', args, {env, shell: false, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit']});
  const stop = () => child.kill('SIGTERM');
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const [code] = await once(child, 'exit');
    return code ?? 1;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

export async function tunnel(argv, source = process.env, invoke = launch) {
  const [command, flag] = argv;
  if (!['doctor', 'run'].includes(command) || argv.length > 2 || (flag !== undefined && flag !== '--http')) {
    throw Error('usage');
  }
  const ids = services(source.LIFE_CHATGPT_SERVICES);
  if (!/^tunnel_(?:[a-z0-9]{4}_)?[a-z0-9]{32}$/.test(source.CONTROL_PLANE_TUNNEL_ID ?? '') ||
      !source.CONTROL_PLANE_API_KEY?.trim()) throw Error('configuration');

  const env = Object.fromEntries(Object.entries(source).filter(([key]) => systemKeys.has(key.toUpperCase())));
  env.CONTROL_PLANE_TUNNEL_ID = source.CONTROL_PLANE_TUNNEL_ID;
  env.CONTROL_PLANE_API_KEY = source.CONTROL_PLANE_API_KEY;
  env.HEALTH_LISTEN_ADDR = '127.0.0.1:8080';
  const args = command === 'doctor' ? ['doctor', '--explain'] : ['run'];
  if (!flag) {
    env.MCP_COMMAND = quoted(process.execPath) + ' ' + quoted(entry);
    env.LIFE_CHATGPT_SERVICES = ids.join(',');
    for (const id of ids) {
      for (const suffix of ['TOKEN', 'KEY', 'ENTRY']) {
        const key = 'LIFE_' + id.toUpperCase() + '_' + suffix;
        if (source[key]) env[key] = source[key];
      }
    }
    return invoke(args, env);
  }

  // HTTP mode keeps provider credentials in this process and isolates the local
  // hop with a fresh bearer and an OS-assigned loopback port on every launch.
  const token = randomBytes(32).toString('base64url');
  const server = createMcpServer({token, env: source});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    env.MCP_SERVER_URL = 'http://127.0.0.1:' + server.address().port + '/mcp';
    env.MCP_OAUTH_DISCOVERY = 'disabled';
    env.MCP_EXTRA_HEADERS = 'Authorization: env:LIFE_HTTP_AUTH';
    env.LIFE_HTTP_AUTH = 'Bearer ' + token;
    return await invoke(args, env);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await tunnel(process.argv.slice(2)); }
  catch (err) {
    console.error(err.code === 'ENOENT' ? '未找到 tunnel-client，请安装官方客户端并加入 PATH。' :
      '用法 node scripts/chatgpt-tunnel.mjs doctor|run [--http]。检查服务列表、CONTROL_PLANE_TUNNEL_ID 和 CONTROL_PLANE_API_KEY。');
    process.exitCode = 1;
  }
}
