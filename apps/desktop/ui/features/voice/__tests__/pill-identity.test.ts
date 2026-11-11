import { expect, test } from 'vitest';
import { pillAgent } from '../model/agent-identity.js';

test('every Unicode control character is stripped, matching native is_control', () => {
  // U+0085 and U+009F are C1 controls that a plain ASCII check lets through.
  const agent = pillAgent({ harnessId: 'co\u0085dex', modelId: 'gp\u009ft-5' }, 'Co\u0007dex', 'GPT\u0085-5');
  expect(agent).toEqual({ harnessId: 'codex', harnessName: 'Codex', modelId: 'gpt-5', modelName: 'GPT-5' });
  expect(JSON.stringify(agent)).not.toMatch(/\p{Cc}/u);
});

test('an id that is only control characters is not an agent', () => {
  expect(pillAgent({ harnessId: '\u0085', modelId: null }, null, null)).toBeUndefined();
});
