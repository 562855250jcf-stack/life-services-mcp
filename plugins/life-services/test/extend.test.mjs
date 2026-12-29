import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localOptions} from '../src/providers.mjs';

test('additional providers accept local options without DSH configuration or literal keys',()=>{
  const p={id:'transit',source:'local',endpoint:'https://example.invalid/mcp',timeoutMs:3000};
  assert.deepEqual(localOptions({...p,auth:'none'},{}),{url:p.endpoint,headers:{},timeoutMs:3000});
  assert.equal(localOptions({...p,auth:'token'},{LIFE_TRANSIT_TOKEN:'test-only'}).headers.Authorization,'Bearer test-only');
  assert.equal(new URL(localOptions({...p,auth:'key'},{LIFE_TRANSIT_KEY:'a+#&b'}).url).searchParams.get('key'),'a+#&b');
  for(const auth of ['key','token','header'])assert.throws(()=>localOptions({...p,auth},{}));
  assert.throws(()=>localOptions({...p,auth:'none',endpoint:'http://example.invalid/mcp'},{}));
});
