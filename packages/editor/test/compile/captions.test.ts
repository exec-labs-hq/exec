import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintHyperframeHtml } from '@hyperframes/lint';
import {
  buildTimelinePlan,
  compile,
  deleteCaptionWord,
  groupCaptionWords,
  mergeCaptionWords,
  nudgeCaptionWord,
  splitCaptionWord,
  type CaptionPosition,
  type CaptionStyle,
  type CaptionWord,
  type Timeline,
} from '../../src/index.js';
import { createTestOptions, HASH_FONT_A, makeCaptionClip, makeVideoClip } from './fixtures.js';

function extractSpecTweenCalls(compiledHtml: string): Array<{ method: string; args: unknown[] }> {
  const scriptMatch = /<script>([\s\S]*?)<\/script>/iu.exec(compiledHtml);
  assert.notEqual(scriptMatch, null, 'expected inline <script> block in compiled output');
  const iifeRe = /\(function\s*\(\)\s*\{([\s\S]*?)\}\)\(\);/gu;
  let blockMatch: RegExpExecArray | null;
  let mainBody = '';
  while ((blockMatch = iifeRe.exec(scriptMatch![1]!)) !== null) {
    if (blockMatch[1]!.includes('window.__timelines["main"] = tl;')) {
      mainBody = blockMatch[1]!;
    }
  }
  assert.notEqual(mainBody, '', 'expected main timeline IIFE');

  const quoteKeys = (expr: string): string => {
    let out = '';
    let inStr = false;
    let i = 0;
    while (i < expr.length) {
      const ch = expr[i]!;
      if (inStr) {
        out += ch;
        if (ch === '\\' && i + 1 < expr.length) {
          out += expr[i + 1]!;
          i += 2;
          continue;
        }
        if (ch === '"') inStr = false;
        i += 1;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '{' || ch === ',') {
        out += ch;
        i += 1;
        while (i < expr.length && /\s/u.test(expr[i]!)) {
          out += expr[i]!;
          i += 1;
        }
        const km = /^([A-Za-z_$][A-Za-z0-9_$]*)(\s*:)/u.exec(expr.slice(i));
        if (km) {
          out += `"${km[1]}"${km[2]}`;
          i += km[0].length;
        }
        continue;
      }
      out += ch;
      i += 1;
    }
    return out;
  };

  const callRe = /\btl\.(fromTo|to|set)\(([\s\S]*?)\);/gu;
  const calls: Array<{ method: string; args: unknown[] }> = [];
  let m: RegExpExecArray | null;
  let rawCount = 0;
  while ((m = callRe.exec(mainBody)) !== null) {
    rawCount += 1;
    const args = JSON.parse(`[${quoteKeys(m[2]!)}]`) as unknown[];
    calls.push({ method: m[1]!, args });
  }
  assert.equal(calls.length, rawCount, 'every tl.<method>(...) call must parse for #exec-timeline-spec');
  return calls;
}

test('groupCaptionWords groups words into phrases by word count, char budget, punctuation, and pause gap', () => {
  const words: CaptionWord[] = [
    { ms: 0, dur: 250, text: 'Cut' },
    { ms: 260, dur: 250, text: 'every' },
    { ms: 520, dur: 280, text: 'take' },
    { ms: 820, dur: 320, text: 'fast.' },
    { ms: 1200, dur: 300, text: 'Then' },
    { ms: 1520, dur: 350, text: 'ship' },
    { ms: 2500, dur: 400, text: 'cleanly' },
    { ms: 2920, dur: 300, text: 'today' },
  ];

  const groups = groupCaptionWords(words, { maxWordsPerLine: 5, pauseBreakMs: 500 });
  assert.equal(groups.length, 3);
  assert.deepEqual(
    groups[0]!.words.map((w) => w.text),
    ['Cut', 'every', 'take', 'fast.'],
  );
  assert.equal(groups[0]!.startMs, 0);
  assert.equal(groups[0]!.endMs, 1140);
  assert.deepEqual(
    groups[1]!.words.map((w) => w.text),
    ['Then', 'ship'],
  );
  assert.deepEqual(
    groups[2]!.words.map((w) => w.text),
    ['cleanly', 'today'],
  );
  assert.equal(groups[2]!.words[0]!.index, 6);
});

test('word-table edit helpers mergeCaptionWords, splitCaptionWord, deleteCaptionWord, and nudgeCaptionWord are pure', () => {
  const original: CaptionWord[] = [
    { ms: 100, dur: 300, text: 'Build' },
    { ms: 450, dur: 350, text: 'once' },
    { ms: 850, dur: 400, text: 'everywhere' },
  ];
  const snapshot = structuredClone(original);

  const merged = mergeCaptionWords(original, 0);
  assert.deepEqual(original, snapshot, 'mergeCaptionWords must not mutate input');
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0], { ms: 100, dur: 700, text: 'Build once' });
  assert.deepEqual(mergeCaptionWords(original, 99), original);

  const splitWhitespace = splitCaptionWord(merged, 0);
  assert.equal(splitWhitespace.length, 3);
  assert.equal(splitWhitespace[0]!.text, 'Build');
  assert.equal(splitWhitespace[1]!.text, 'once');
  assert.equal(splitWhitespace[0]!.ms, 100);
  assert.equal(splitWhitespace[0]!.dur + splitWhitespace[1]!.dur, 700);
  assert.equal(splitWhitespace[1]!.ms, splitWhitespace[0]!.ms + splitWhitespace[0]!.dur);

  const splitSingle = splitCaptionWord(original, 2, 5);
  assert.equal(splitSingle.length, 4);
  assert.equal(splitSingle[2]!.text, 'every');
  assert.equal(splitSingle[3]!.text, 'where');
  assert.equal(splitSingle[2]!.dur + splitSingle[3]!.dur, 400);

  const deleted = deleteCaptionWord(original, 1);
  assert.deepEqual(original, snapshot, 'deleteCaptionWord must not mutate input');
  assert.deepEqual(
    deleted.map((w) => w.text),
    ['Build', 'everywhere'],
  );

  const nudged = nudgeCaptionWord(original, 0, -250);
  assert.equal(nudged[0]!.ms, 0);
});

test('compile emits deterministic GSAP timelines and spans for pop, karaoke, lines, and minimal with 0 lint issues', async () => {
  const styles: CaptionStyle[] = ['pop', 'karaoke', 'lines', 'minimal'];
  const positions: CaptionPosition[] = ['top', 'center', 'bottom'];
  const sampleWords: CaptionWord[] = [
    { ms: 0, dur: 320, text: 'Voice' },
    { ms: 350, dur: 380, text: 'drives' },
    { ms: 760, dur: 420, text: 'the' },
    { ms: 1200, dur: 450, text: 'story.' },
    { ms: 1900, dur: 400, text: 'Captions' },
    { ms: 2350, dur: 450, text: 'follow.' },
  ];

  const signaturesByStyle = new Map<CaptionStyle, string>();

  for (let i = 0; i < styles.length; i++) {
    const style = styles[i]!;
    const position = positions[i % positions.length]!;
    const timeline: Timeline = {
      settings: { width: 1080, height: 1920, fps: 30 },
      tracks: [
        { id: 'trk_v1', kind: 'video', name: 'V1', order: 0, muted: false, locked: false, gainDb: 0 },
        { id: 'trk_c1', kind: 'caption', name: 'Captions', order: 1, muted: false, locked: false, gainDb: 0 },
      ],
      clips: [
        makeVideoClip({ dur: 120, inMs: 0 }),
        makeCaptionClip({
          id: `cap_${style}`,
          start: 15,
          dur: 90,
          words: sampleWords,
          style,
          position,
          scale: 1.25,
          colorToken: i % 2 === 0 ? 'accent' : '--text-primary',
        }),
      ],
    };

    const plan = buildTimelinePlan(timeline, {
      brand: {
        colors: { accent: '#3b82f6', primary: '#f5f5f7' },
        fonts: [{ family: 'BrandDisplay', hash: HASH_FONT_A, ext: 'woff2' }],
      },
    });

    const resA = compile(plan, createTestOptions());
    const resB = compile(plan, createTestOptions());
    assert.equal(resA.html, resB.html, `${style} must compile deterministically`);

    assert.match(resA.html, new RegExp(`data-caption-style="${style}"`, 'u'));
    assert.match(resA.html, new RegExp(`data-caption-position="${position}"`, 'u'));
    assert.match(resA.html, /--caption-scale:1\.25/u);
    assert.match(resA.html, /BrandDisplay/u);
    if (i % 2 === 0) {
      assert.match(resA.html, /--brand-accent/u);
    } else {
      assert.match(resA.html, /--text-primary/u);
    }

    for (let w = 0; w < sampleWords.length; w++) {
      assert.match(resA.html, new RegExp(`id="c_cap_${style}_w${w}"`, 'u'));
    }

    const calls = extractSpecTweenCalls(resA.html).filter((c) => {
      const sel = String(c.args[0] ?? '');
      return sel.startsWith(`#c_cap_${style}`);
    });
    assert.ok(calls.length >= 2, `expected caption GSAP tweens on main timeline for ${style}`);
    signaturesByStyle.set(
      style,
      JSON.stringify(calls.map((c) => [c.method, String(c.args[0]).replace(style, 'S'), c.args[1]])),
    );

    const lint = await lintHyperframeHtml(resA.html, { host: 'studio' });
    assert.equal(lint.errorCount, 0, `${style} lint errors: ${JSON.stringify(lint.findings)}`);
    assert.equal(lint.warningCount, 0, `${style} lint warnings: ${JSON.stringify(lint.findings)}`);
  }

  // All 4 styles must produce distinct GSAP tween structures
  assert.equal(new Set(signaturesByStyle.values()).size, 4);
});
