import { describe, expect, test } from 'vitest';
import { composerFormClassName, composerNotice, composerPlaceholder } from '../form-class.js';

function borderTokens(className: string): { resting: string[]; focusWithin: string[] } {
  const tokens = className.split(/\s+/).filter(Boolean);
  return {
    resting: tokens.filter((token) => token.startsWith('border-') && token !== 'border-b-0'),
    focusWithin: tokens
      .filter((token) => token.startsWith('focus-within:border-'))
      .map((token) => token.slice('focus-within:'.length)),
  };
}

describe('composerFormClassName', () => {
  test.each([
    { name: 'home', layout: 'home' as const, compact: false },
    { name: 'docked', layout: 'docked' as const, compact: false },
    { name: 'compact', layout: 'docked' as const, compact: true },
  ])('$name mode differentiates resting border from focus-within border', ({ layout, compact }) => {
    const cls = composerFormClassName({ layout, compact, expanded: false, dragOver: false });
    const { resting, focusWithin } = borderTokens(cls);
    expect(resting).toEqual(['border-border']);
    expect(focusWithin).toEqual(['border-(--composer-focus-border)']);
    expect(resting).not.toEqual(focusWithin);
    expect(cls).not.toContain('border-primary');
  });

  test('dragOver applies primary border and ring highlight only while dragging', () => {
    const homeDrag = composerFormClassName({ layout: 'home', compact: false, expanded: true, dragOver: true });
    expect(homeDrag).toContain('border-primary');
    expect(homeDrag).toContain('ring-1 ring-primary/20');
    expect(homeDrag).not.toContain('pb-4');

    const dockedDrag = composerFormClassName({ layout: 'docked', compact: false, expanded: false, dragOver: true });
    expect(dockedDrag).toContain('border-primary');
    expect(dockedDrag).toContain('ring-1 ring-primary/20');

    const compactDrag = composerFormClassName({ layout: 'docked', compact: true, expanded: false, dragOver: true });
    expect(compactDrag).toContain('border-primary');
    expect(compactDrag).toContain('ring-1 ring-primary/20');
  });

  test('composerNotice and composerPlaceholder format expected copy', () => {
    expect(composerNotice('free-flow', undefined)).toContain('Free-flow starts work immediately.');
    expect(composerNotice('terminal-repository-required', 'Codex')).toBe('Choose a repository for Codex to work in.');
    expect(composerNotice(null, 'Codex')).toBeNull();
    expect(composerPlaceholder({ title: 'SPEC.md' }, 'Fallback')).toBe('Ask an agent to edit SPEC.md...');
    expect(composerPlaceholder(null, 'Fallback')).toBe('Fallback');
  });
});
