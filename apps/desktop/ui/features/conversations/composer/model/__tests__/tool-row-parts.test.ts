import { expect, test } from 'vitest';
import { toolRowParts } from '../tool-row-parts.js';

test('a shell command reads as "Ran" with the script as its chip, like a chat row', () => {
  expect(toolRowParts("Ran /bin/zsh -lc 'cat untitled-2.md'")).toEqual({ label: 'Ran', chip: 'cat untitled-2.md', input: 'cat untitled-2.md' });
  expect(toolRowParts(`Ran /bin/zsh -lc "ls -la"`)).toMatchObject({ label: 'Ran', chip: 'ls -la' });
  expect(toolRowParts('Ran npm test')).toEqual({ label: 'Ran', chip: 'npm test', input: 'npm test' });
});

test('a multi-line script shows its first line and keeps the whole script for expansion', () => {
  const script = "python3 - <<'PY'\nprint(1)\nPY";
  expect(toolRowParts(`Ran /bin/zsh -lc "${script}"`)).toEqual({ label: 'Ran', chip: "python3 - <<'PY'", input: script });
});

test('a plain tool name keeps its detail as the chip', () => {
  expect(toolRowParts('Bash')).toEqual({ label: 'Bash', chip: null, input: 'Bash' });
  expect(toolRowParts('Read', 'src/main.ts')).toEqual({ label: 'Read', chip: 'src/main.ts', input: 'Read\nsrc/main.ts' });
});

test('very large titles are shortened for the row and kept in full for expansion', () => {
  const huge = `Ran /bin/zsh -lc 'echo ${'x'.repeat(50_000)}'`;
  const parts = toolRowParts(huge);
  expect(parts.chip!.length).toBeLessThanOrEqual(64);
  expect(parts.chip!.endsWith('…')).toBe(true);
  expect(parts.input!.startsWith('echo xxx')).toBe(true);
  const longName = toolRowParts('w'.repeat(500), 'd'.repeat(500));
  expect(longName.label.length).toBeLessThanOrEqual(48);
  expect(longName.chip!.length).toBeLessThanOrEqual(64);
  expect(longName.input).toContain('wwww');
});
