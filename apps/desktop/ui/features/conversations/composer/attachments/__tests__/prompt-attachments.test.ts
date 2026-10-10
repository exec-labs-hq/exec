import assert from 'node:assert/strict';
import { test } from 'vitest';

import { createPromptAttachment, formatAttachmentsForSubmit, splitAttachmentName } from '../public.js';

/**
 * The only words this module writes are the `Attached N files:` line and the
 * paths under it. Everything after the blank line is the person's own message,
 * so the fixtures below use a placeholder to keep that boundary obvious.
 */
test('a sent message names the attachment for the agent, with its full path', () => {
  const one = createPromptAttachment('/Users/x/Desktop/shot.png')!;
  const two = createPromptAttachment('/Users/x/repo/src/main.ts')!;
  const typed = 'TYPED MESSAGE';

  // A single attachment is announced, not just pasted in as a bare line.
  assert.equal(
    formatAttachmentsForSubmit([one], typed),
    `Attached 1 file:\n/Users/x/Desktop/shot.png\n\n${typed}`,
  );
  // Many attachments carry the count so the agent knows how many to expect.
  assert.equal(
    formatAttachmentsForSubmit([one, two], typed),
    `Attached 2 files:\n/Users/x/Desktop/shot.png\n/Users/x/repo/src/main.ts\n\n${typed}`,
  );
  // An attachment with no typed words still says what was attached.
  assert.equal(
    formatAttachmentsForSubmit([one], '   '),
    'Attached 1 file:\n/Users/x/Desktop/shot.png',
  );
  // No attachment leaves the typed message exactly as written.
  assert.equal(formatAttachmentsForSubmit([], typed), typed);
  // We never add an instruction of our own: no verb is put in the person's mouth.
  assert.doesNotMatch(formatAttachmentsForSubmit([one, two], typed), /compare|review|analy/i);
});

test('a long name keeps the tail that tells two screenshots apart', () => {
  assert.deepEqual(splitAttachmentName('Screenshot 2026-07-27 at 4.10.40 PM.png'), {
    head: 'Screenshot 2026-07-27 at ',
    tail: '4.10.40 PM.png',
  });
  assert.deepEqual(splitAttachmentName('Screenshot 2026-07-27 at 10.48.00 AM.png'), {
    head: 'Screenshot 2026-07-27 at ',
    tail: '10.48.00 AM.png',
  });
  // Short names are never cut.
  assert.deepEqual(splitAttachmentName('main.ts'), { head: 'main.ts', tail: '' });
  // A long name without spaces still keeps its extension visible.
  assert.deepEqual(splitAttachmentName('use-conversation-restore-pointer.ts'), {
    head: 'use-conversation-re',
    tail: 'store-pointer.ts',
  });
});
