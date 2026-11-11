import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const read = (relative: string): string => readFileSync(new URL(relative, import.meta.url), 'utf8');
const meterCss = read('../effort-meter.css');
const surgeTiers = ['light', 'standard', 'bright'];

// Fail-before-fix: these rules lived in console.css, which only the Console window loads. The call pill is
// its own window, so it drew the same meter with no surge, bloom, ripple or label roll-in.
test('the meter\'s effects are in the shared stylesheet, so every window that draws the meter has them', () => {
  expect(read('../index.css')).toMatch(/@import\s+['"]\.\/effort-meter\.css['"]/);
  expect(read('../console.css')).not.toMatch(/\.effort-/);
  expect(read('../../companion/main.tsx')).toContain("'../styles/index.css'");
  expect(read('../../app/console/entry.tsx')).toContain("'../../styles/index.css'");
});

test('every effect class the meter and its panel use has a rule, including each tier it picks at run time', () => {
  const used = new Set<string>();
  for (const file of ['EffortMeter.tsx', 'EffortPanel.tsx']) {
    const source = read(`../../features/conversations/composer/components/${file}`);
    for (const match of source.matchAll(/\beffort-[a-z]+(?:-[a-z]+)*\b(?!-\$)/g)) used.add(match[0]);
  }
  expect(used.size).toBeGreaterThan(5);
  for (const name of used) expect(meterCss, name).toContain(`.${name}`);
  for (const tier of surgeTiers) {
    for (const prefix of ['effort-surge', 'effort-fill-bloom']) expect(meterCss, `${prefix}-${tier}`).toContain(`.${prefix}-${tier}`);
  }
});

test('reduced motion turns every effect off in the one place they are defined', () => {
  const reduced = meterCss.slice(meterCss.indexOf('@media (prefers-reduced-motion: reduce)'));
  for (const name of ['.effort-fill', '.effort-handle', '.effort-surge', '.effort-handle-ripple', '.effort-label-in']) {
    expect(reduced, name).toContain(name);
  }
});
