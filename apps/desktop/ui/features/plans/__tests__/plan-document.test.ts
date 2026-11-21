import { expect, test } from 'vitest';

import { stripPlanHeader } from '../model/plan-document.js';

const HEADER = '---\nexec: plan/v1\nid: EXE-42\nkind: feature\nstatus: planned\ntitle: T\nsummary: S\nupdated: 2026-10-02T14:02:00Z\n---\n';

test('hides the header block and the approval note from plan.md only', () => {
  const text = `${HEADER}\n> Human approval required. Not approved yet.\n\n# Plan: X\n\n> A real quote.\n`;

  expect(stripPlanHeader(text, true)).toBe('# Plan: X\n\n> A real quote.\n');
  expect(stripPlanHeader(text, false)).toBe('> Human approval required. Not approved yet.\n\n# Plan: X\n\n> A real quote.\n');
});

test('leaves text without a header untouched, including a horizontal rule', () => {
  expect(stripPlanHeader('# Request\n\nHello\n', true)).toBe('# Request\n\nHello\n');
  expect(stripPlanHeader('---\nnot a header\n\nbody', false)).toBe('---\nnot a header\n\nbody');
});

test('hides the checklist marker and the agent-only item ids, but nothing outside the checklist', () => {
  const text = `${HEADER}\n# Plan\n\n- [ ] C9 not a checklist item\n\n## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [x] C1 Done\n- [ ] C12 Open\n\n## Notes\n\n- [ ] C3 kept\n`;

  expect(stripPlanHeader(text, true)).toBe(
    '# Plan\n\n- [ ] C9 not a checklist item\n\n## Checklist\n\n- [x] Done\n- [ ] Open\n\n## Notes\n\n- [ ] C3 kept\n',
  );
  expect(stripPlanHeader('# Doc\n\n<!-- exec-checklist:v1 agent-managed -->\n- [ ] C1 x\n', false)).toBe('# Doc\n\n- [ ] x\n');
});

test('preserves backtick-fenced checklist examples verbatim', () => {
  const fenced = '```md\n## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [ ] C1 Keep fenced id\n```';
  expect(stripPlanHeader(`${HEADER}\n# Plan\n\n${fenced}\n`, true)).toBe(`# Plan\n\n${fenced}\n`);
});

test('preserves tilde-fenced checklist examples while formatting a real checklist and keeping trailing notes', () => {
  const example = '~~~markdown\n## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [ ] C1 Example step\n~~~';
  const text = [
    HEADER.trimEnd(),
    '',
    '# Plan',
    '',
    'Inline ```C9``` code span stays inline.',
    '',
    example,
    '',
    '## Checklist',
    '',
    '<!-- exec-checklist:v1 agent-managed -->',
    '- [ ] C1 Real step',
    '',
    '## Notes',
    '',
    '- [ ] C2 Follow-up note',
    '',
  ].join('\n');

  expect(stripPlanHeader(text, true)).toBe([
    '# Plan',
    '',
    'Inline ```C9``` code span stays inline.',
    '',
    example,
    '',
    '## Checklist',
    '',
    '- [ ] Real step',
    '',
    '## Notes',
    '',
    '- [ ] C2 Follow-up note',
    '',
  ].join('\n'));
});

test('handles CRLF input with both a fenced checklist example and a real checklist section', () => {
  const crlfHeader = HEADER.replaceAll('\n', '\r\n');
  const crlfBody = [
    '> Human approval required. Not approved yet.',
    '',
    '# Plan',
    '',
    '```md',
    '## Checklist',
    '',
    '<!-- exec-checklist:v1 agent-managed -->',
    '- [ ] C1 Example step',
    '```',
    '',
    '## Checklist',
    '',
    '<!-- exec-checklist:v1 agent-managed -->',
    '- [x] C1 Real step',
    '',
    '## Notes',
    '',
    '- [ ] C2 Kept note',
    '',
  ].join('\r\n');

  expect(stripPlanHeader(`${crlfHeader}\r\n${crlfBody}`, true)).toBe([
    '# Plan',
    '',
    '```md',
    '## Checklist',
    '',
    '<!-- exec-checklist:v1 agent-managed -->',
    '- [ ] C1 Example step',
    '```',
    '',
    '## Checklist',
    '',
    '- [x] Real step',
    '',
    '## Notes',
    '',
    '- [ ] C2 Kept note',
    '',
  ].join('\r\n'));
});
