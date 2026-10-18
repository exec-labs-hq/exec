/**
 * The rendered half of a Markdown workspace tab.
 *
 * Preview exists because a wide GFM table is the one thing nobody can read as
 * source, so a table that comes out as pipes is the whole feature failing. The
 * rest of these guard the properties that are expensive to get wrong: no marker
 * ever reaches the reader, no untrusted string ever reaches the DOM as HTML,
 * and the document itself is never touched.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { MarkdownPreview } from '../MarkdownPreview.js';

const render = (content: string): string =>
  renderToStaticMarkup(createElement(MarkdownPreview, { content }));

test('a GFM table renders as a table, with the delimiter row read and dropped', () => {
  const html = render([
    '| Position | Model | Resolved |',
    '| ---: | :--- | :---: |',
    '| 1 | Claude 4.5 Opus | 76.8% |',
    '| 2 | Gemini 3 Flash | 75.8% |',
    '',
  ].join('\n'));

  assert.match(html, /<table><thead><tr><th[^>]*>Position<\/th>/);
  assert.match(html, /<tbody><tr><td[^>]*>1<\/td>/);
  assert.equal((html.match(/<tr>/g) ?? []).length, 3, 'a header row and two body rows');
  // The delimiter row is alignment, not content.
  assert.ok(!html.includes('---'), 'the delimiter row is never rendered');
  assert.ok(!html.includes('|'), 'no pipe survives into the reader\u2019s document');
  assert.match(html, /<th style="text-align:right">Position/, 'right alignment is read from `---:`');
  assert.match(html, /<th style="text-align:center">Resolved/, 'centre alignment is read from `:---:`');
});

test('no Markdown marker reaches the reader', () => {
  const html = render([
    '# Comparing LLMs',
    '',
    '## Results',
    '',
    'A **verified** subset with `mini-swe-agent` and [the leaderboard](https://www.swebench.com/).',
    '',
    '- One',
    '- Two',
    '',
    '> A quote',
    '',
    '---',
    '',
  ].join('\n'));

  assert.match(html, /<h1 data-address="s1">Comparing LLMs<\/h1>/, 'no # survives beside the title');
  assert.match(html, /<h2 data-address="s1\/s1">Results<\/h2>/,
    'and each heading carries the address the plan rail navigates by');
  assert.match(html, /<strong>verified<\/strong>/);
  assert.match(html, /<code>mini-swe-agent<\/code>/);
  assert.match(html, /<ul><li>One<\/li><li>Two<\/li><\/ul>/);
  assert.match(html, /<blockquote><p>A quote<\/p><\/blockquote>/);
  assert.match(html, /<hr\/?>/);
  for (const marker of ['#', '**', '`', '- One', '&gt; A quote']) {
    assert.ok(!html.includes(marker), `${marker} must not reach the reader`);
  }
});

test('a link opens through the shell and never navigates the window', () => {
  const html = render('See [the leaderboard](https://www.swebench.com/).\n');
  assert.match(html, /<a href="https:\/\/www\.swebench\.com\/">the leaderboard<\/a>/);
  assert.ok(!html.includes('https://www.swebench.com/</a>'), 'the target is not the label');
});

test('a scheme that is not a web address is never handed to the shell', () => {
  // A Markdown file in a worktree is untrusted: an agent wrote the last version
  // of it, and `javascript:` or `file:` must not become a clickable action.
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,<b>x</b>']) {
    const html = render(`[click](${url})\n`);
    assert.ok(!html.includes('<a '), `${url} must not render as a link`);
    assert.match(html, /click/, 'the text is still shown');
  }
});

test('raw HTML in the document is shown as text, never mounted', () => {
  const html = render('<img src=x onerror="alert(1)"> and <b>bold</b>\n');
  assert.ok(!html.includes('<img'), 'no element from the document is mounted');
  assert.ok(!html.includes('<b>bold</b>'), 'and no inline tag either');
  assert.match(html, /&lt;img src=x onerror=/, 'it is escaped text, not an attribute');
  assert.match(html, /&lt;b&gt;bold&lt;\/b&gt;/, 'it is readable as the text it is');
});

test('a task list keeps its state and drops its brackets, marker and all', () => {
  const html = render([
    '- [x] Address space <!-- exec:task=t1 -->',
    '- [ ] Hash guard <!-- exec:task=t2 -->',
    '',
  ].join('\n'));

  assert.match(html, /<ul class="exec-doc-tasks">/);
  assert.match(html, /data-checked="true"[^>]*aria-label="Completed task"/);
  assert.match(html, /data-checked="false"[^>]*aria-label="Task not completed"/);
  assert.match(html, /Address space/);
  assert.ok(!html.includes('[x]') && !html.includes('[ ]'), 'the box replaces its brackets');
  // The durable identity is in the bytes on purpose, and is never for reading.
  assert.ok(!html.includes('exec:task'), 'Exec bookkeeping is not part of the document');
});

test('a fenced code block keeps every character it was given', () => {
  const html = render('```ts\nconst a = 1 < 2;\n```\n');
  assert.match(html, /<pre><code>const a = 1 &lt; 2;<\/code><\/pre>/);
  assert.ok(!html.includes('```'), 'the fence is not part of the code');
  assert.ok(!html.includes('>ts<'), 'the info string is not a line of the block');
});

test('a heading is addressed the same way in the rendered document as in the editor', async () => {
  // The plan rail navigates by address. If the two halves numbered sections
  // differently, Contents would scroll to one section and highlight another.
  const { EditorState } = await import('@codemirror/state');
  const { ensureSyntaxTree } = await import('@codemirror/language');
  const { markdown, markdownLanguage } = await import('@codemirror/lang-markdown');
  const { GFM } = await import('@lezer/markdown');
  const { deriveStructure } = await import('../../canvas/structure/model.js');

  const plan = [
    '# Durable transcript recovery',
    '',
    '## Model',
    '',
    'Claim identity at wire admission.',
    '',
    '## Verification',
    '',
    '### Fault injection',
    '',
    'Kill the writer mid-commit.',
    '',
  ].join('\n');

  let state = EditorState.create({
    doc: plan,
    extensions: [markdown({ base: markdownLanguage, extensions: [GFM] })],
  });
  // An editor keeps parsing in the background, but this state has no view. The
  // parser stops at a wall-clock budget, so on a busy machine the tree can be cut
  // short. Finish the parse so the test depends on the document, not on timing.
  assert.ok(ensureSyntaxTree(state, state.doc.length, 10_000));
  // Completing the mutable parse context does not replace the old state tree.
  state = state.update({}).state;
  const editor = deriveStructure(state);
  const html = render(plan);

  const addresses = [...html.matchAll(/data-address="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(addresses, editor.headings.map((heading) => heading.address));
  assert.deepEqual(addresses, ['s1', 's1/s1', 's1/s2', 's1/s2/s1']);
});

test('a headless outline includes headings beyond the editor initial parse viewport', async () => {
  const { markdownStructure } = await import('../model/markdown.js');
  const content = '# Intro\n\n' + 'Long paragraph content. '.repeat(1_000)
    + '\n\n## Details\n\n## Verification\n\n### Recovery\n';
  assert.deepEqual(markdownStructure(content).headings.map((heading) => heading.address),
    ['s1', 's1/s1', 's1/s2', 's1/s2/s1']);
});

test('a fenced mermaid block renders synchronously through Pele without a placeholder', () => {
  const html = render([
    '# Architecture',
    '',
    '```mermaid',
    'flowchart LR',
    '  A[Markdown] --> B[Pele SVG]',
    '```',
    '',
  ].join('\n'));

  assert.match(html, /<figure class="exec-doc-diagram cm-mermaid-widget" aria-label="Diagram">/);
  assert.match(html, /<svg[^>]*class="pele pele-flowchart"/);
  assert.match(html, /Pele SVG/);
  assert.ok(!html.includes('Drawing…'), 'synchronous Pele rendering never flashes a placeholder');
});

test('an invalid mermaid block renders its parse error as escaped text, never markup', () => {
  const html = render([
    '```mermaid',
    'flowchart TD',
    '  A --> B -->',
    '  C[[[<img src=x onerror=alert(1)>',
    '```',
    '',
  ].join('\n'));

  assert.match(html, /Can\u2019t draw this diagram/);
  assert.match(html, /Parse error on line 3/);
  assert.ok(!html.includes('<img'), 'diagram source in error messages is never mounted as HTML');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});
