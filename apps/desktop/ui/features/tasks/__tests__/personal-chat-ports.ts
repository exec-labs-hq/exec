import { vi } from 'vitest';

/** Spies shared by the module-mock factories and the tests. */
export const ports = {
  view: vi.fn(), run: vi.fn(), copy: vi.fn(), copySources: vi.fn(), openAttachment: vi.fn(), respond: vi.fn(),
  messages: vi.fn(), answer: vi.fn(), preview: vi.fn(), scope: vi.fn(), refreshRuns: vi.fn(), refreshQuestions: vi.fn(),
};
