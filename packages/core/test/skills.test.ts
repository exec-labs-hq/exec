import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig } from '../src/config.js';
import { Kernel } from '../src/kernel/Kernel.js';

test('skills discovered cheaply and activated on demand', async () => {
  const k = new Kernel(defaultConfig());
  await k.loadExtensions();

  // discovery: name+description in the catalog and system prompt, body NOT loaded
  const cat = k.skills.catalog();
  assert.ok(cat.some((s) => s.name === 'git-insights'));
  assert.match(k.context.systemPrompt(), /git-insights/);

  // contributed tool absent before activation
  const before = k.tools.specs().map((t) => t.name);
  assert.equal(before.includes('git_log'), false);

  // progressive disclosure: activate registers the tool and returns the body
  const body = await k.skills.activate('git-insights');
  assert.match(body, /git-insights/);
  assert.match(body, /git_log/);

  const after = k.tools.specs().map((t) => t.name);
  assert.ok(after.includes('git_log'));

  // idempotent: re-activating doesn't double-register or throw
  await k.skills.activate('git-insights');
  assert.equal(after.filter((n) => n === 'git_log').length, 1);
});
