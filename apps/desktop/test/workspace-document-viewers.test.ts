/**
 * Guards for the document viewers: the words people read, and the page window
 * that decides how much memory a document costs.
 *
 * The PDF.js lifecycle itself is not unit tested here. Its failure modes are
 * "the worker is still alive after close" and "a stale render painted", which a
 * mock of PDF.js would assert against the mock rather than against the library.
 * Those belong in the manual capture checklist in the Design PRD.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { formatName, noticeCopy, sizeLabel } from '../ui/features/workspace/documents/model/messages.js';
import { extractPageText, pageWindow, renderScale } from '../ui/features/workspace/documents/pdf/model/lifecycle.js';
import { findInPage, normalize, stepHit } from '../ui/features/workspace/documents/pdf/model/search.js';
import { splitRange } from '../ui/features/workspace/documents/pdf/model/ranges.js';
import { resolveScale, stepZoom, zoomLabel } from '../ui/features/workspace/documents/pdf/model/zoom.js';
import { passwordOutcome } from '../ui/features/workspace/documents/pdf/model/errors.js';
import { PasswordResponses } from 'pdfjs-dist';

const LIMIT = '512 MB';

test('a message names the format the way a person would say it', () => {
  assert.equal(formatName({ kind: 'word' }), 'Word document');
  assert.equal(formatName({ kind: 'powerpoint' }), 'PowerPoint presentation');
  assert.equal(formatName({ kind: 'accessDatabase' }), 'Access database');
  // An unrecognised format falls back to its extension rather than to a guess.
  assert.equal(formatName({ kind: 'unknown', extension: 'xyz' }), '.xyz');
});

test('an unrecognised format still produces a sentence that reads', () => {
  // ".xyz file previews aren't supported yet" reads like a typo, so the
  // unnamed cases take their own phrasing rather than one template.
  assert.equal(
    noticeCopy('unsupportedFormat', { kind: 'unknown', extension: 'xyz' }, LIMIT).title,
    "\u002exyz files aren't supported yet",
  );
  assert.equal(
    noticeCopy('unsupportedFormat', { kind: 'unknown', extension: '' }, LIMIT).title,
    "This kind of file can't be previewed yet",
  );
});

test('the title carries the reason, so it is never a generic phrase', () => {
  const copy = noticeCopy('unsupportedFormat', { kind: 'word' }, LIMIT);
  assert.equal(copy.title, "Word document previews aren't supported yet");
  assert.equal(copy.action, 'openExternally');
});

test('no message leaks internal vocabulary or blames the person', () => {
  // From docs/architecture/error-ux.md. These words describe how the application is built,
  // which is never the person's problem to solve.
  const forbidden = [
    'sidecar', 'local service', 'handshake', 'transport', 'rejected', 'bridge',
    'capability', 'descriptor', 'protocol', 'null', 'undefined', 'error code',
  ];
  const reasons = [
    'unsupportedFormat', 'tooLarge', 'passwordProtected', 'corrupt',
    'fileMissing', 'fileChanged', 'loadFailed',
  ] as const;

  for (const reason of reasons) {
    const copy = noticeCopy(reason, { kind: 'word' }, LIMIT);
    const text = `${copy.title} ${copy.body ?? ''}`.toLowerCase();
    for (const term of forbidden) {
      assert.ok(!text.includes(term), `"${reason}" must not say "${term}": ${text}`);
    }
    // Every message says something specific. A bare "Something went wrong" is
    // the failure this whole surface exists to avoid.
    assert.ok(copy.title.length > 0 && !/^(error|failed)$/i.test(copy.title));
    // At most one action, always. Two is a decision nobody asked to make.
    assert.ok(['openExternally', 'tryAgain', 'cancel', 'none'].includes(copy.action));
  }
});

test('the page window covers every page on screen, not just the first', () => {
  // At low zoom several pages are visible at once. A window built around one
  // page would leave the rest blank, which reads as a broken document.
  assert.deepEqual(pageWindow({ first: 3, last: 7 }, 20), [2, 3, 4, 5, 6, 7, 8]);
});

test('the page window never leaves the document', () => {
  // Overscan at the very start and the very end must not produce page 0 or a
  // page past the last, which would be a fetch that always fails.
  assert.deepEqual(pageWindow({ first: 1, last: 1 }, 3), [1, 2]);
  assert.deepEqual(pageWindow({ first: 3, last: 3 }, 3), [2, 3]);
  assert.deepEqual(pageWindow({ first: 1, last: 1 }, 1), [1]);
});

test('render scale is capped so canvas memory cannot grow without bound', () => {
  // Canvas cost is quadratic in this number. An uncapped 3x display would make
  // one zoomed page hundreds of megabytes.
  assert.equal(renderScale(1), 1);
  assert.equal(renderScale(2), 2);
  assert.equal(renderScale(3), 2);
  // A device that reports nothing usable still renders at 1x rather than 0x,
  // which would produce a zero-sized canvas and a blank page.
  assert.equal(renderScale(0), 1);
  assert.equal(renderScale(Number.NaN), 1);
});

test('search finds text across whitespace that extraction invented', () => {
  // PDF extraction splits words across items and inserts layout whitespace a
  // person never sees, so a literal search fails on text plainly on the page.
  assert.equal(findInPage('Annual   \n Report 2026', 'annual report', 3).length, 1);
  assert.equal(findInPage('no match here', 'annual', 1).length, 0);
  // Every occurrence, and matches never overlap each other.
  assert.deepEqual(
    findInPage('aaa', 'aa', 1).map((hit) => hit.index),
    [0],
  );
  assert.equal(findInPage('one two one two one', 'one', 5).length, 3);
});

test('stepping through results wraps in both directions', () => {
  // A document has no natural end for a search. Stopping at the last hit would
  // make a person believe there were no more.
  assert.equal(stepHit(2, 3, 1), 0);
  assert.equal(stepHit(0, 3, -1), 2);
  assert.equal(stepHit(-1, 0, 1), -1);
});

test('fit modes follow the pane instead of freezing a number', () => {
  const page = { width: 600, height: 800 };
  // Fit width divides by width alone; fit page must satisfy both axes, so it
  // takes the tighter of the two and the whole page stays visible.
  assert.equal(resolveScale({ kind: 'fitWidth' }, page, { width: 648, height: 400 }), 1);
  assert.equal(resolveScale({ kind: 'fitPage' }, page, { width: 648, height: 448 }), 0.5);
  // A fixed scale ignores the pane entirely.
  assert.equal(resolveScale({ kind: 'fixed', scale: 2 }, page, { width: 100, height: 100 }), 2);
  // Clamped, so a sliver of a split pane cannot drive a page to nothing.
  assert.equal(resolveScale({ kind: 'fitWidth' }, page, { width: 10, height: 10 }), 0.5);
});

test('zoom steps land on stops from wherever a fit mode resolved to', () => {
  // Stepping from a fit mode must move somewhere adjacent to what is on screen,
  // not jump back to 100 percent.
  assert.equal(stepZoom(1.37, 1), 1.5);
  assert.equal(stepZoom(1.37, -1), 1.25);
  // The ends hold rather than wrapping to the opposite extreme.
  assert.equal(stepZoom(4, 1), 4);
  assert.equal(stepZoom(0.5, -1), 0.5);
});

test('the zoom label says what the mode promises, not a frozen number', () => {
  assert.equal(zoomLabel({ kind: 'fitWidth' }, 1.37), 'Fit width');
  assert.equal(zoomLabel({ kind: 'fitPage' }, 0.8), 'Fit page');
  assert.equal(zoomLabel({ kind: 'fixed', scale: 1.25 }, 1.25), '125%');
});

test('a size label is a rule someone can hold in their head', () => {
  // "Files over 47.68 MB" reads like a bug. Whole numbers only.
  assert.equal(sizeLabel(50 * 1024 * 1024), '50 MB');
  assert.equal(sizeLabel(512 * 1024 * 1024), '512 MB');
  assert.equal(sizeLabel(2 * 1024 * 1024 * 1024), '2 GB');
});

test('a file past its limit is a size problem, never a format problem', () => {
  // Telling someone their Word document is an unsupported format when the real
  // issue is its size sends them looking for a converter they do not need.
  const copy = noticeCopy('tooLarge', { kind: 'word' }, sizeLabel(50 * 1024 * 1024));
  assert.equal(copy.title, 'This file is too large to preview');
  assert.equal(copy.body, 'Files over 50 MB need another app');
  assert.equal(copy.action, 'openExternally');
});

test('a locked document tells the two password cases apart', () => {
  // "This file is password protected" is an explanation the first time and an
  // insult the second time, when what someone needs to hear is that the
  // password they just typed was wrong.
  assert.equal(passwordOutcome({ name: 'PasswordException', code: PasswordResponses.NEED_PASSWORD }), 'needed');
  assert.equal(passwordOutcome({ name: 'PasswordException', code: PasswordResponses.INCORRECT_PASSWORD }), 'incorrect');
  // Anything that is not a lock must fall through to the ordinary failure path
  // rather than showing a password field for a corrupt file.
  assert.equal(passwordOutcome({ name: 'InvalidPDFException' }), null);
  assert.equal(passwordOutcome(new Error('network')), null);
  assert.equal(passwordOutcome(null), null);
});

test('extraction reconstructs words and spaces from glyph positions', () => {
  // A PDF stores glyphs at coordinates, not words. "Annual Report" is routinely
  // two items with no space character between them, because the space is a gap
  // in the layout. Joining items directly produced "AnnualReport", so a search
  // for a phrase plainly visible on the page found nothing.
  const item = (str: string, x: number, width: number, extra: object = {}) => ({
    str,
    width,
    height: 10,
    transform: [10, 0, 0, 10, x, 100],
    ...extra,
  });

  const spaced = extractPageText([item('Annual', 0, 40), item('Report', 45, 40)]);
  assert.equal(spaced.text, 'Annual Report');

  // The opposite error is just as damaging. Kerning splits single words across
  // items, and inserting a space between every item turns "difficult" into
  // "diffi cult", which breaks the same search in the other direction.
  const kerned = extractPageText([item('diffi', 0, 25), item('cult', 25.5, 20)]);
  assert.equal(kerned.text, 'difficult');

  // A new line is a boundary the extractor already knows about.
  const lines = extractPageText([
    item('first', 0, 25, { hasEOL: true }),
    item('second', 0, 30),
  ]);
  assert.equal(lines.text, 'first\nsecond');

  // Every piece must point back at the characters it produced, or a match
  // cannot be marked on the page.
  const [first, second] = spaced.pieces;
  assert.equal(spaced.text.slice(first?.start, first?.end), 'Annual');
  assert.equal(spaced.text.slice(second?.start, second?.end), 'Report');
});

test('a match can be mapped back to the characters that produced it', () => {
  // Search normalises whitespace so extraction artefacts cannot break a match.
  // Without an index map that is a one-way trip, and the find bar can only
  // report a count and move to a page, which is what it used to do.
  const source = 'The  Annual \n  Report of 2026';
  const [hit] = findInPage(source, 'annual report', 1);
  assert.ok(hit, 'the phrase is on the page despite the extra whitespace');
  assert.equal(source.slice(hit.start, hit.end), 'Annual \n  Report');

  const { text, map } = normalize(source);
  assert.equal(text, 'the annual report of 2026');
  // The map has one entry past the end so a match ending at the end still maps.
  assert.equal(map.length, text.length + 1);
  for (let index = 0; index < text.length; index += 1) {
    const original = source[map[index] as number] as string;
    const normalised = text[index] as string;
    assert.equal(
      /\s/.test(normalised) ? /\s/.test(original) : original.toLowerCase(),
      /\s/.test(normalised) ? true : normalised,
    );
  }
});

test('the render window is capped however many pages appear visible', () => {
  // The window comes from measuring which pages intersect the viewport, and a
  // measurement can be wrong. Unrendered pages once had no height at all, so
  // hundreds of them reported as visible at once. The memory bound must not
  // depend on that measurement being right.
  const huge = pageWindow({ first: 1, last: 500 }, 1000);
  assert.ok(huge.length <= 12, `window must stay bounded, got ${huge.length}`);
  assert.equal(huge[0], 1);
});

test('an oversized range is split rather than truncated or refused', () => {
  // PDF.js decides a source supports ranges by testing whether its URL scheme is
  // http, so a custom scheme silently disables ranges and the library asks for
  // the whole file in one request. Supplying the transport explicitly is what
  // fixes that, and splitting is what keeps a large request inside the size a
  // single response may carry. Answering with fewer bytes than asked for is not
  // an option: PDF.js treats the reply as the exact range it requested.
  const chunks = splitRange(0, 10, 4);
  assert.deepEqual(chunks, [
    { from: 0, to: 4 },
    { from: 4, to: 8 },
    { from: 8, to: 10 },
  ]);
  // The pieces must cover the request exactly, with no gap and no overlap.
  assert.equal(chunks.reduce((n, c) => n + (c.to - c.from), 0), 10);

  // A range that already fits is one request, not a special case.
  assert.deepEqual(splitRange(5, 9, 100), [{ from: 5, to: 9 }]);
  assert.deepEqual(splitRange(4, 4, 10), []);
});
