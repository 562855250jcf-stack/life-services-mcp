import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../scripts/codex-config.mjs', import.meta.url));
const entry = fileURLToPath(new URL('../plugins/life-services/server.mjs', import.meta.url));
const generate = cwd => {
  const r = spawnSync(process.execPath, [script], {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 10000,
  });
  assert.ifError(r.error);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  return r.stdout;
};

test('Codex configuration is independent of cwd and quotes absolute paths', () => {
  const toml = generate(dirname(script));
  assert.equal(toml, generate(dirname(entry)));
  const value = key => JSON.parse(toml.match(new RegExp('^' + key + ' = (.+)$', 'm'))[1]);
  assert.equal(value('command'), process.execPath);
  assert.deepEqual(value('args'), [entry]);
  assert.equal(value('cwd'), dirname(entry));
  assert.ok([value('command'), value('cwd'), ...value('args')].every(p => isAbsolute(p)));
  assert.equal(value('enabled'), true);
  assert.equal(value('approval_mode'), 'prompt');
  assert.deepEqual(toml.match(/^\[.*\]$/gm), ['[mcp_servers.life]', '[mcp_servers.life.tools.life_confirm]']);
  assert.doesNotMatch(toml, /^\s*(?:env|env_vars|bearer_token_env_var|http_headers)\s*=/m);
});

test('marketplace and bundled Codex manifest resolve to the same entry', () => {
  const json = url => JSON.parse(readFileSync(url, 'utf8'));
  const marketplace = json(new URL('../.agents/plugins/marketplace.json', import.meta.url));
  assert.equal(marketplace.name, 'local-life');
  const plugin = marketplace.plugins.find(item => item.name === 'life-services');
  assert.equal(plugin.source.source, 'local');
  const root = new URL(plugin.source.path + '/', new URL('../', import.meta.url));
  const manifest = json(new URL('.codex-plugin/plugin.json', root));
  assert.equal(manifest.name, plugin.name);
  const server = json(new URL(manifest.mcpServers, root)).mcpServers.life;
  assert.equal(server.command, 'node');
  assert.equal(server.args.length, 1);
  assert.equal(fileURLToPath(new URL(server.args[0], root)), entry);
});
