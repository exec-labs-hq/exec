import { describe, expect, test } from 'vitest';

import { intelligentUiDeveloperInstructions } from '../../../../../../packages/core/src/harness-host/mcp/intelligentUiInstructions.js';
import { BUILTINS } from '../model/builtins.js';
import { CATALOG } from '../model/catalog.js';
import { parseMarkup } from '../model/markup-parse.js';
import { initialState, resolveView } from '../model/resolve.js';
import { splitMessage } from '../model/segments.js';

/** The guidance the agent receives lives in core; the language it describes lives here. They must not drift. */
const text = intelligentUiDeveloperInstructions();

describe('agent instructions', () => {
  test('the example is a view that draws cleanly', () => {
    const view = splitMessage(text).find((segment) => segment.kind === 'view');
    if (view?.kind !== 'view') throw new Error('The instructions carry no example view');
    const doc = parseMarkup(view.source);
    const start = initialState(doc);
    const resolved = resolveView(doc, start.values);
    expect([...doc.diagnostics, ...start.diagnostics, ...resolved.diagnostics]).toEqual([]);
    expect(resolved.elements).toHaveLength(1);
  });

  test('every element the instructions name exists, and every element is named', () => {
    const named = [...text.matchAll(/<([a-z]+)[ >/]/g)].map((match) => match[1]!);
    for (const tag of named) expect(Object.keys(CATALOG), tag).toContain(tag);
    for (const tag of Object.keys(CATALOG)) expect(named, tag).toContain(tag);
  });

  test('every function the instructions list exists', () => {
    const line = text.split('\n').find((candidate) => candidate.startsWith('Functions:'))!;
    const names = [...line.matchAll(/\b([a-zA-Z]+)(?=[( ])/g)].map((match) => match[1]!).filter((name) => name !== 'Functions');
    for (const name of ['round', 'floor', 'ceil', 'abs', 'pow', 'sqrt', 'clamp', 'min', 'max', 'sum', 'avg', 'len', 'range', 'join', 'includes', 'pluck', 'sortBy', 'filterBy', 'upper', 'lower', 'fixed', 'number', 'money', 'percent']) {
      expect(names, name).toContain(name);
      expect(Object.keys(BUILTINS), name).toContain(name);
    }
  });
});
