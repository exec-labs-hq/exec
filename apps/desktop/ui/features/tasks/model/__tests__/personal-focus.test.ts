import { afterEach, expect, test } from 'vitest';
import { FOCUS_TTL_MS, clearPersonalFocus, peekPersonalFocus, publishPersonalFocus, resolveFocusWorker } from '../personal-focus.js';
import type { PersonalContent, PersonalWorkRow } from '../personal-types.js';

afterEach(clearPersonalFocus);

const row = (workerId: string, extra: Partial<PersonalWorkRow> = {}): PersonalWorkRow => ({ workerId, presentationId: workerId,
  depth: 0, title: workerId, label: 'Working', tone: 'neutral', cause: null, canStop: false, canRetry: false, canSteer: false,
  needsAnswer: false, generation: 1, questions: [], results: [], missing: [], ...extra } as PersonalWorkRow);
const work = (...rows: PersonalWorkRow[]): PersonalContent[] => [{ kind: 'work', id: 'w', pending: false, rows }];
const question = (messageId: string) => ({ kind: 'question', id: messageId, workerId: 'w_b', text: 'Which?', message: { messageId } }) as never;

test('a request is for exactly one chat and expires', () => {
  publishPersonalFocus({ chatId: 'thread-1', workId: 'w_a' }, 1000);
  expect(peekPersonalFocus('thread-2', 1001)).toBeNull();
  expect(peekPersonalFocus('thread-1', 1001)).toMatchObject({ workId: 'w_a' });
  expect(peekPersonalFocus('thread-1', 1000 + FOCUS_TTL_MS + 1)).toBeNull();
  expect(peekPersonalFocus('thread-1', 1002)).toBeNull();
});

test('the question wins, then the current-generation result, then the work', () => {
  const content = work(row('w_a'), row('w_b', { questions: [question('q1')] }), row('w_c', { generation: 2 }));
  expect(resolveFocusWorker(content, { chatId: 'c', workId: 'w_a', decisionId: 'q1' })).toBe('w_b');
  expect(resolveFocusWorker(content, { chatId: 'c', workId: 'w_a', resultId: 'w_c:2:9' })).toBe('w_c');
  expect(resolveFocusWorker(content, { chatId: 'c', workId: 'w_a', resultId: 'w_c:1:9' })).toBe('w_a');
  expect(resolveFocusWorker(content, { chatId: 'c', workId: 'w_a' })).toBe('w_a');
});

test('ids with nothing visible, or malformed result ids, focus nothing', () => {
  const content = work(row('w_a'));
  expect(resolveFocusWorker(content, { chatId: 'c', workId: 'gone', decisionId: 'gone', resultId: 'gone:1:1' })).toBeNull();
  expect(resolveFocusWorker(content, { chatId: 'c', resultId: 'w_a' })).toBeNull();
  expect(resolveFocusWorker(content, { chatId: 'c', resultId: 'w_a:x:1' })).toBeNull();
  expect(resolveFocusWorker([], { chatId: 'c', workId: 'w_a' })).toBeNull();
});
