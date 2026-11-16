import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

import { intelligentUiDeveloperInstructions } from '../../../../../../packages/core/src/harness-host/mcp/intelligentUiInstructions.js';
import {
  BUILTINS,
  CATALOG,
  MAX_LESSON_SCENES,
  MAX_SCENE_SAY_CHARS,
  initialState,
  parseMarkup,
  resolveView,
  splitMessage,
} from '@exec-core/exec-ui';
import { MAX_SCENES } from '../runtime/lesson-conductor.js';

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

  test('a lesson is for being taught, not for every question: plain by default, and offered when it would help', () => {
    expect(text).toContain('Answer in plain words by default.');
    expect(text).toMatch(/only when the person asks to be taught or walked through/);
    expect(text).toMatch(/Yes or no questions, facts, definitions[^.]*follow-ups after a lesson get one to three sentences and no `exec-ui` block, even when the person says "explain"/);
    expect(text).toContain('end with one sentence offering it');
    expect(text).not.toContain('asks you to explain or teach something, answer with a lesson');
  });

  test('every element the instructions name exists, and every element is named', () => {
    const named = [...text.matchAll(/<([a-z]+)[ >/]/g)].map((match) => match[1]!);
    for (const tag of named) expect(Object.keys(CATALOG), tag).toContain(tag);
    for (const tag of Object.keys(CATALOG)) expect(named, tag).toContain(tag);
  });

  test('every function the instructions list exists, and every builtin is listed', () => {
    const line = text.split('\n').find((candidate) => candidate.startsWith('Functions:'))!;
    const names = [...line.matchAll(/\b([a-zA-Z]+)(?=[( ])/g)].map((match) => match[1]!).filter((name) => name !== 'Functions');
    expect(new Set(names)).toEqual(new Set(Object.keys(BUILTINS)));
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
