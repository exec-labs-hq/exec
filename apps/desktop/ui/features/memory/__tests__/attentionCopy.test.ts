import { describe, expect, it } from 'vitest';
import { attentionCopy } from '../components/attentionCopy.js';

describe('attentionCopy', () => {
  it('converts stored reasons into the approved plain-language copy', () => {
    expect(attentionCopy('lesson_limit')).toBe('Lesson limit reached for today. Continues tomorrow.');
    expect(attentionCopy('new_limit')).toBe('Daily limit reached. Continues tomorrow.');
    expect(attentionCopy('unknown')).toBe('Something went wrong.');
  });

  it('names every lesson writer failure in at most three words', () => {
    const expected: Record<string, string> = {
      writer_not_installed: 'Writer not installed',
      writer_disabled: 'Writer turned off',
      writer_signed_out: 'Sign in needed',
      writer_no_credits: 'No credits',
      writer_timed_out: 'Writer timed out',
      writer_unavailable: 'Writer failed',
      writer_unsupported: 'Not supported',
      writer_account_changed: 'Account changed',
      bad_output: 'Bad answer',
      no_writer: 'No writer chosen',
    };
    for (const [code, copy] of Object.entries(expected)) {
      expect(attentionCopy(code)).toBe(copy);
      expect(copy.split(' ').length).toBeLessThanOrEqual(3);
    }
  });
});
