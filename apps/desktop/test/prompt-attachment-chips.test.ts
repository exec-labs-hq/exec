import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const uiRoot = fileURLToPath(new URL('../ui/', import.meta.url));
const read = (relative: string): string => readFileSync(new URL(relative, import.meta.url), 'utf8');

const attachmentModule = await import('../ui/features/conversations/composer/attachments/public.js');
const chips = read('../ui/features/conversations/composer/attachments/components/PromptAttachmentChips.tsx');
const harnessComposer = read('../ui/features/conversations/composer/components/HarnessComposer.tsx');
const composerAttachments = read('../ui/features/conversations/composer/components/ComposerAttachments.tsx');
const planComposer = read('../ui/features/goals/editor/composer/components/PlanComposerInput.tsx');
const attachmentPublic = read('../ui/features/conversations/composer/attachments/public.ts');

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...tsxFiles(full));
      continue;
    }
    if (full.endsWith('.tsx')) out.push(full);
  }
  return out;
}

/**
 * The bug this guards: Astryx's `Icon` spreads caller props after its own, so a
 * `className` on `<Icon>` replaces the class carrying width and height and the
 * glyph paints at its intrinsic size — which is how an attachment chip ended up
 * with a 24px icon overlapping its own label.
 */
test('no Icon carries a className, which would erase its size class', () => {
  const offenders: string[] = [];
  for (const file of tsxFiles(uiRoot)) {
    const source = readFileSync(file, 'utf8');
    for (const element of source.match(/<Icon\b[^>]*>/g) ?? []) {
      if (/\bclassName=/.test(element)) offenders.push(path.relative(uiRoot, file));
    }
  }
  assert.deepEqual(offenders, []);
});

test('both composers render the one shared attachment chip row', () => {
  assert.match(harnessComposer, /<ComposerAttachments\b/);
  for (const source of [composerAttachments, planComposer]) {
    assert.match(source, /<PromptAttachmentChips\b/);
    // No hand-rolled chip markup may return alongside the shared row.
    assert.doesNotMatch(source, /aria-label="Attached files"/);
  }
});

test('final attachment consumers use the Composer port', () => {
  assert.match(attachmentPublic, /from '\.\/components\/PromptAttachmentChips\.js';/);
  assert.ok(planComposer.includes("from '../../../../conversations/composer/attachments/public.js';"));
});

test('a chip stays small enough to read as a note on the message, not a file row', () => {
  assert.match(chips, /h-\[22px\]/);
  assert.match(chips, /text-\[11\.5px\]/);
  assert.match(chips, /pb-1\.5 pt-1\.5/);
  // A 12px glyph is the largest that belongs on a 22px chip.
  assert.doesNotMatch(chips, /size="(sm|md|lg)"/);
});

/**
 * The only words this module writes are the `Attached N files:` line and the
 * paths under it. Everything after the blank line is the person's own message,
 * so the fixtures below use a placeholder to keep that boundary obvious.
 */
test('a sent message names the attachment for the agent, with its full path', () => {
  const { createPromptAttachment, formatAttachmentsForSubmit } = attachmentModule;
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
  const { splitAttachmentName } = attachmentModule;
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
