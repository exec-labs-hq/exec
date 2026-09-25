import { expect, test } from 'vitest';

import { planningModePrompt } from '../planning-mode-prompt.js';

test('adds the fixed planning-skill instruction without replacing the request text', () => {
  const request = 'Add OAuth device flow.';

  expect(planningModePrompt(request)).toBe(
    'Use the exec-planning skill.\n'
      + 'This is an Exec Plan-mode session. Create and validate the run-local Markdown plan before replying.\n'
      + 'Keep the chat response very brief. Do not modify product files, start reviews, or delegate work.\n\n'
      + 'User request:\n'
      + request,
  );
});
