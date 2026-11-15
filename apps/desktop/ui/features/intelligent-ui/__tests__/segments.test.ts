import { describe, expect, test } from 'vitest';

import { parseMarkup } from '../model/markup-parse.js';
import { initialState, resolveView, type ViewElement } from '../model/resolve.js';
import { MAX_VIEW_SOURCE, hasIntelligentUi, hasLesson, splitMessage, withoutViews } from '../model/segments.js';

describe('splitMessage', () => {
  test('leaves a message without a view as one prose segment', () => {
    expect(splitMessage('Hello\n\n```ts\nconst a = 1;\n```')).toEqual([{ kind: 'markdown', text: 'Hello\n\n```ts\nconst a = 1;\n```' }]);
    expect(hasIntelligentUi('plain')).toBe(false);
  });

  test('separates prose from a complete view, in order', () => {
    const segments = splitMessage('Intro\n\n```exec-ui\n<text>Hi</text>\n```\n\nOutro');
    expect(segments).toEqual([
      { kind: 'markdown', text: 'Intro\n' },
      { kind: 'view', source: '<text>Hi</text>', complete: true },
      { kind: 'markdown', text: '\nOutro' },
    ]);
  });

  test('marks a view still being written as incomplete', () => {
    expect(splitMessage('Intro\n```exec-ui\n<card>\n  <text>Par')).toEqual([
      { kind: 'markdown', text: 'Intro' },
      { kind: 'view', source: '<card>\n  <text>Par', complete: false },
    ]);
  });

  test('finds several views and tilde fences', () => {
    const kinds = splitMessage('```exec-ui\na\n```\ntext\n~~~exec-ui\nb\n~~~').map((segment) => segment.kind);
    expect(kinds).toEqual(['view', 'markdown', 'view']);
  });

  test('does not treat the format shown inside another code fence as a view', () => {
    const content = '````markdown\n```exec-ui\n<text>demo</text>\n```\n````\nDone';
    expect(splitMessage(content).map((segment) => segment.kind)).toEqual(['markdown']);
  });

  test('needs a closing fence at least as long as the opening one', () => {
    const segments = splitMessage('````exec-ui\n```\nstill inside\n````\nafter');
    expect(segments[0]).toEqual({ kind: 'view', source: '```\nstill inside', complete: true });
  });

  test('accepts an indented fence and extra words after the language', () => {
    expect(splitMessage('  ```exec-ui view\nx\n  ```')[0]).toMatchObject({ kind: 'view', source: 'x', complete: true });
  });
});

describe('hasLesson', () => {
  test('is true once a lesson has begun inside a view, even before the view is closed', () => {
    expect(hasLesson('Sure.\n\n```exec-ui\n<lesson title="T">')).toBe(true);
  });

  test('is false for prose that mentions a lesson, or a view that is not one', () => {
    expect(hasLesson('Here is a <lesson> tag.')).toBe(false);
    expect(hasLesson('```exec-ui\n<card title="x"></card>\n```')).toBe(false);
  });

  test('rejects prose, foreign code fences, prefix tags, and quoted text that mention exec-ui and <lesson', () => {
    expect(hasLesson('In `exec-ui`, a `<lesson>` block holds scenes.')).toBe(false);
    expect(hasLesson('````markdown\n```exec-ui\n<lesson title="Demo"><scene say="Hi."/></lesson>\n```\n````')).toBe(false);
    expect(hasLesson('```xml\n<!-- exec-ui -->\n<lesson title="Demo"/>\n```')).toBe(false);
    expect(hasLesson('    ```exec-ui\n    <lesson title="Indented"/>\n    ```')).toBe(false);
    expect(hasLesson('```exec-ui-extra\n<lesson title="Wrong fence"/>\n```')).toBe(false);
    expect(hasLesson('```exec-ui\n<lesson-plan title="Not a lesson"/>\n```')).toBe(false);
    expect(hasLesson('```exec-ui\n<lessonnote>text</lessonnote>\n```')).toBe(false);
    expect(hasLesson('```exec-ui\n<card title="Using <lesson> tags"><text>{"<lesson>"}</text></card>\n```')).toBe(false);
  });

  test('recognizes case-insensitive <Lesson> tags that parseMarkup and resolveView render', () => {
    expect(hasLesson('```exec-ui\n<Lesson title="Tides"><scene say="One."/></Lesson>\n```')).toBe(true);
    expect(hasLesson('~~~exec-ui\n<LESSON title="Tides">\n')).toBe(true);
  });

  test('agrees with splitMessage + parseMarkup + resolveView across 7,000 generated inputs', () => {
    const containsLesson = (elements: readonly ViewElement[]): boolean => (
      elements.some((el) => el.tag === 'lesson' || containsLesson(el.children))
    );
    const rendersLesson = (content: string): boolean => splitMessage(content).some((segment) => {
      if (segment.kind !== 'view' || segment.source.length > MAX_VIEW_SOURCE) return false;
      const doc = parseMarkup(segment.source);
      return containsLesson(resolveView(doc, initialState(doc).values).elements);
    });

    let seed = 0xdecafbad;
    const pick = <T>(items: readonly T[]): T => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return items[Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * items.length)]!;
    };

    for (let i = 0; i < 7_000; i += 1) {
      const bucket = i % 14;
      let sample = '';
      if (bucket === 0) sample = `In exec-ui, <lesson title="T${i}"> holds scenes.`;
      else if (bucket === 1) sample = `Put \`\`\`exec-ui\`\`\` around \`<lesson title="T${i}">\`.`;
      else if (bucket === 2) sample = `Example:\n\`\`\`\`${pick(['markdown', 'md', 'xml'])}\n\`\`\`exec-ui\n<lesson title="T${i}"/>\n\`\`\`\n\`\`\`\``;
      else if (bucket === 3) sample = `    \`\`\`exec-ui\n    <lesson title="T${i}"/>\n    \`\`\``;
      else if (bucket === 4) sample = `\`\`\`${pick(['exec-ui-extra', 'exec-ui2', 'my-exec-ui'])}\n<lesson title="T${i}"/>\n\`\`\``;
      else if (bucket === 5) sample = `~~~exec-ui\n<lesson title="T${i}"><scene say="Hi"/></lesson>\n~~~`;
      else if (bucket === 6) sample = `${' '.repeat((i % 3) + 1)}\`\`\`   exec-ui view\n<lesson title="T${i}"/>\n\`\`\``;
      else if (bucket === 7) sample = `\`\`\`exec-ui\n<${pick(['Lesson', 'LESSON', 'LeSsOn'])} title="T${i}"><scene say="Hi"/></lesson>\n\`\`\``;
      else if (bucket === 8) sample = `\`\`\`exec-ui\n<${pick(['lesson-plan', 'lessonnote', 'lessons'])} title="T${i}"/>\n\`\`\``;
      else if (bucket === 9) sample = `\`\`\`exec-ui\n<card title="About <lesson>"><text>{"<lesson title='x'>"}</text></card>\n\`\`\``;
      else if (bucket === 10) sample = `Sure.\n\`\`\`exec-ui\n<lesson title="Stream ${i}">\n  <scene say="One.">`;
      else if (bucket === 11) sample = `\`\`\`exec-ui\n<lesson title="Full ${i}"><scene say="One."><text>Alpha</text></scene></lesson>\n\`\`\``;
      else if (bucket === 12) sample = `\`\`\`exec-ui\n{@state n = ${i % 10}}\n<card title="Calc"><slider bind="n" min={0} max={10}/></card>\n\`\`\``;
      else sample = `\`\`\`exec-ui\n<lesson title="Huge ${i}"><scene say="One."><text>${'x'.repeat(MAX_VIEW_SOURCE + 100)}</text></scene></lesson>\n\`\`\``;

      expect(hasLesson(sample)).toBe(rendersLesson(sample));
    }
  });
});

describe('withoutViews', () => {
  test('keeps the words around a view and drops the view', () => {
    expect(withoutViews('Intro.\n\n```exec-ui\n<text>Hi</text>\n```\n\nOutro.')).toBe('Intro.\n\nOutro.');
  });

  test('is empty when the reply was only a view, and leaves other code fences alone', () => {
    expect(withoutViews('```exec-ui\n<text>Hi</text>\n```')).toBe('');
    expect(withoutViews('Run:\n\n```ts\nconst a = 1;\n```')).toBe('Run:\n\n```ts\nconst a = 1;\n```');
  });
});
