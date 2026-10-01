import { describe, expect, it } from 'vitest';
import { attentionCopy } from '../components/attentionCopy.js';

describe('attentionCopy', () => {
  it('converts stored reasons into the approved plain-language copy', () => {
    expect(attentionCopy('writer_unavailable')).toBe("Your lesson writer isn't available. Trying again shortly.");
    expect(attentionCopy('no_writer')).toBe('Choose a lesson writer in Memory settings.');
    expect(attentionCopy('lesson_limit')).toBe('Lesson limit reached for today. Continues tomorrow.');
    expect(attentionCopy('new_limit')).toBe('Daily limit reached. Continues tomorrow.');
    expect(attentionCopy('unknown')).toBe('Something went wrong.');
  });
});
