import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

// Resolve relative to the checked-out repository, not the caller's working directory.
const entry = fileURLToPath(new URL('../plugins/life-services/server.mjs', import.meta.url));
const quote = text => JSON.stringify(text).replace(/\u007f/g, '\\u007f');

process.stdout.write([
  '[mcp_servers.life]',
  'command = ' + quote(process.execPath),
  'args = [' + quote(entry) + ']',
  'cwd = ' + quote(dirname(entry)),
  'startup_timeout_sec = 15',
  'tool_timeout_sec = 150',
  'enabled = true',
  ...(process.argv.includes('--kuaidi100') ? [
    'env_vars = ["LIFE_KUAIDI100_KEY", "KUAIDI100_API_KEY", "LIFE_KUAIDI100_TRANSPORT", "LIFE_KUAIDI100_ENTRY"]'
  ] : []),
  '',
  '[mcp_servers.life.tools.life_confirm]',
  'approval_mode = "prompt"',
  '',
].join('\n'));
