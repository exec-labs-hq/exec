import { describe, expect, test } from 'vitest';

import { parseAgentToolCapacity } from '../agent-tool-capacity.js';

describe('parseAgentToolCapacity', () => {
  test('accepts bounded aggregate capacity', () => {
    expect(parseAgentToolCapacity({ active: 3, limit: 24 })).toEqual({ active: 3, limit: 24 });
  });

  test.each([
    null,
    {},
    { active: -1, limit: 24 },
    { active: 25, limit: 24 },
    { active: 1.5, limit: 24 },
    { active: 1, limit: 0 },
  ])('rejects a malformed aggregate capacity payload: %j', (value) => {
    expect(() => parseAgentToolCapacity(value)).toThrow();
  });
});
