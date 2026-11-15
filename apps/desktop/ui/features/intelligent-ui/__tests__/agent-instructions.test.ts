import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

import { intelligentUiDeveloperInstructions } from '../../../../../../packages/core/src/harness-host/mcp/intelligentUiInstructions.js';
import { BUILTINS } from '../model/builtins.js';
import { CATALOG, MAX_LESSON_SCENES, MAX_SCENE_SAY_CHARS } from '../model/catalog.js';
import { MAX_SCENES } from '../runtime/lesson-conductor.js';
import { parseMarkup } from '../model/markup-parse.js';
import { initialState, resolveView } from '../model/resolve.js';
import { splitMessage } from '../model/segments.js';

/** The guidance the agent receives lives in core; the language it describes lives here. They must not drift. */
const text = intelligentUiDeveloperInstructions();

describe('agent instructions', () => {
  test('every example is a view that draws cleanly', () => {
    const views = splitMessage(text).flatMap((segment) => (segment.kind === 'view' ? [segment] : []));
    expect(views).toHaveLength(2);
    for (const view of views) {
      const doc = parseMarkup(view.source);
      const start = initialState(doc);
      const resolved = resolveView(doc, start.values);
      expect([...doc.diagnostics, ...start.diagnostics, ...resolved.diagnostics]).toEqual([]);
      expect(resolved.elements).toHaveLength(1);
    }
  });

  test('the example lesson is a lesson of closed scenes the conductor can speak', () => {
    const view = splitMessage(text).flatMap((segment) => (segment.kind === 'view' ? [segment] : [])).at(1);
    const doc = parseMarkup(view?.source ?? '');
    const lesson = resolveView(doc, initialState(doc).values).elements[0];
    expect(lesson?.tag).toBe('lesson');
    expect(lesson?.children.map((scene) => [scene.tag, scene.closed])).toEqual([['scene', true], ['scene', true]]);
    expect(lesson?.children.every((scene) => typeof scene.props.say === 'string' && scene.props.say !== '')).toBe(true);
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

  test('scene and say caps agree across catalog, conductor, guidance, and native voice_narrate', () => {
    expect(MAX_SCENES).toBe(MAX_LESSON_SCENES);
    expect(text).toContain(`at most ${MAX_LESSON_SCENES}`);
    expect(text).toContain(`at most ${MAX_SCENE_SAY_CHARS}`);
    const nativeSource = readFileSync(
      resolve(import.meta.dirname, '../../../../src-tauri/src/voice_input/commands.rs'),
      'utf8',
    );
    expect(nativeSource).toContain(`const MAX_LINE_CHARS: usize = ${MAX_SCENE_SAY_CHARS};`);
  });
});
