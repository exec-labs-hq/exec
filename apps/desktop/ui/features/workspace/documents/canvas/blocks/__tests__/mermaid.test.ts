import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EditorSelection, EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { GFM } from '@lezer/markdown';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('pele', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pele')>();
  return { ...actual, render: vi.fn(actual.render) };
});

const pele = await import('pele');
const { clearMermaidCache, renderMermaid } = await import('../mermaid.js');
const { sanitizeSvg } = await import('../sanitize.js');
const { extractMermaidBody, MERMAID_CANVAS_HEIGHT, mountMermaidCanvas } = await import('../mermaidCanvas.js');
const { openMermaidFullscreen } = await import('../mermaidFullscreen.js');
const { blockWidgets } = await import('../blockWidgets.js');

const DIAGRAMS: Record<string, string> = {
  flowchart:
    'flowchart LR\n  A[Draft] --> B{Ready?}\n  B -- Yes --> C[Publish]\n  subgraph S\n    C\n  end',
  sequence: 'sequenceDiagram\n  A->>B: Save\n  B-->>A: OK\n  Note over A,B: local',
  class:
    'classDiagram\n  class Note {\n    +String title\n    +save() bool\n  }\n  Note <|-- Daily',
  state: 'stateDiagram-v2\n  [*] --> Idle\n  Idle --> Editing : key\n  Editing --> [*]',
  er: 'erDiagram\n  NOTE ||--o{ TAG : has\n  NOTE {\n    string path PK\n  }',
  gantt:
    'gantt\n  dateFormat YYYY-MM-DD\n  section A\n    Task :done, a1, 2026-10-01, 3d\n    Next :crit, after a1, 1d',
  pie: 'pie\n  "A" : 3\n  "B" : 5',
  journey: 'journey\n  title J\n  section S\n    Step: 5: Me',
  gitGraph: 'gitGraph\n  commit\n  branch f\n  commit\n  checkout main\n  merge f',
  mindmap: 'mindmap\n  root((W))\n    A\n    B',
  timeline: 'timeline\n  2026 : One\n  2027 : Two',
  quadrantChart: 'quadrantChart\n  x-axis Low --> High\n  y-axis Low --> High\n  P: [0.3, 0.8]',
  xychart: 'xychart-beta\n  x-axis [a, b]\n  bar [1, 2]\n  line [2, 1]',
  sankey: 'sankey-beta\nA,B,5\nA,C,3',
  block: 'block-beta\n  columns 2\n  A B',
  architecture: 'architecture-beta\n  service a(server)[A]\n  service b(disk)[B]\n  a:R --> L:b',
  kanban: 'kanban\n  todo[To do]\n    t1[One]',
  requirement:
    'requirementDiagram\n  requirement r {\n    id: 1\n    text: t\n  }\n  element e {\n    type: lib\n  }\n  e - satisfies -> r',
  c4: 'C4Context\n  Person(p, "P")\n  System(s, "S")\n  Rel(p, s, "uses")',
  packet: 'packet-beta\n  0-15: "Source"\n  16-31: "Dest"',
  radar: 'radar-beta\n  axis a, b, c\n  curve x["X"]{1, 2, 3}',
  treemap: 'treemap-beta\n"Root"\n  "A": 1\n  "B": 2',
};

function rendered(source: string) {
  const result = renderMermaid(source);
  if (result.kind === 'error') throw new Error(result.message);
  return result;
}

describe('renderMermaid', () => {
  beforeEach(() => {
    clearMermaidCache();
    vi.mocked(pele.render).mockClear();
  });

  test.each(Object.entries(DIAGRAMS))('renders a %s diagram through Pele', (type, source) => {
    const result = rendered(source);
    expect(result.svg).toMatch(new RegExp(`^<svg[^>]*class="pele pele-${type}"`));
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
  });

  test('asks for a fixed-size SVG the canvas can scale and caches repeat calls', () => {
    const first = rendered(DIAGRAMS.flowchart!);
    const second = renderMermaid(DIAGRAMS.flowchart!);
    expect(second).toBe(first);
    expect(pele.render).toHaveBeenCalledTimes(1);
    expect(first.svg).not.toContain('max-width:100%');
    expect(first.svg).toContain(`width="${first.width}"`);
    expect(first.svg).toContain(`viewBox="0 0 ${first.width} ${first.height}"`);
  });

  test('renders again when the UI font setting changes, in the new font', () => {
    const root = document.documentElement;
    root.style.setProperty('--ui-font', 'Avenir, sans-serif');
    const avenir = rendered(DIAGRAMS.flowchart!);
    root.style.setProperty('--ui-font', 'Georgia, serif');
    const georgia = rendered(DIAGRAMS.flowchart!);
    root.style.removeProperty('--ui-font');
    expect(pele.render).toHaveBeenCalledTimes(2);
    expect(avenir.svg).toContain('font-family:var(--pele-font,Avenir, sans-serif)');
    expect(georgia.svg).toContain('font-family:var(--pele-font,Georgia, serif)');
  });

  test('returns Pele syntax, unsupported-type, and limit errors and caches them', () => {
    const syntax = renderMermaid('flowchart TD\n  A --> B -->\n  C[[[ broken');
    expect(syntax.kind).toBe('error');
    if (syntax.kind === 'error') {
      expect(syntax.message).toContain('Parse error on line 3');
      expect(syntax.message).toContain('C[[[ broken');
    }

    const unknown = renderMermaid('zenuml\n  Alice->Bob: hi');
    expect(unknown).toEqual({
      kind: 'error',
      message: 'No diagram type detected for the given text.',
    });

    const huge = 'flowchart TD\n' + '  A --> B\n'.repeat(6000);
    const overLimit = renderMermaid(huge);
    expect(overLimit.kind).toBe('error');
    if (overLimit.kind === 'error') expect(overLimit.message).toMatch(/limit/);
  });

  test('leaves click links inert, gives distinct accessible IDs, and strips HTML from labels', () => {
    const linked = rendered(
      'flowchart LR\n  A --> B\n  click A "https://example.com" "Open"\n  click B "javascript:alert(1)"',
    );
    expect(linked.svg).not.toContain('<a');
    expect(linked.svg).not.toContain('example.com');
    expect(linked.svg).not.toContain('javascript:');

    const a = rendered('flowchart LR\n  accTitle: First\n  A --> B');
    const b = rendered('flowchart LR\n  accTitle: Second\n  A --> B');
    const ids = (svg: string) => [...svg.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids(a.svg).length).toBeGreaterThan(0);
    expect(ids(a.svg).filter((id) => ids(b.svg).includes(id))).toEqual([]);

    const htmlLabel = rendered('flowchart LR\n  A["<img src=x onerror=alert(1)>"] --> B');
    expect(htmlLabel.svg).not.toContain('<img');
    expect(htmlLabel.svg).not.toContain('onerror');
  });

  test('extractMermaidBody extracts body across backtick, tilde, indented, and blockquoted fences', () => {
    expect(extractMermaidBody('```mermaid\nflowchart LR\n  A --> B\n```')).toBe('flowchart LR\n  A --> B');
    expect(extractMermaidBody('~~~mermaid\nflowchart LR\n  A --> B\n~~~')).toBe('flowchart LR\n  A --> B');
    expect(extractMermaidBody('  ~~~~mermaid\n  flowchart LR\n    A --> B\n  ~~~~')).toBe('  flowchart LR\n    A --> B');
    expect(extractMermaidBody('> ~~~mermaid\n> flowchart LR\n>   A --> B\n> ~~~')).toBe('flowchart LR\n  A --> B');
    expect(extractMermaidBody('flowchart LR\n  A --> B')).toBe('flowchart LR\n  A --> B');
  });
});

describe('sanitizeSvg & Pele theme mapping', () => {
  test('strips scripts, event handlers, foreignObject, and javascript: links', () => {
    const clean = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script>'
      + '<rect onclick="alert(2)" width="1" height="1"/>'
      + '<a href="javascript:alert(3)"><text>x</text></a>'
      + '<foreignObject><div onmouseover="alert(4)">y</div></foreignObject></svg>',
    );
    expect(clean).not.toMatch(/script|onclick|onmouseover|javascript:|foreignObject/i);
    expect(clean).toContain('<rect');
  });

  test('mermaid-canvas.css maps every colour variable Pele diagrams use', () => {
    const unmapped = new Set([
      '--pele-font',
      '--pele-font-mono',
      '--pele-title-weight',
      '--pele-heading-weight',
      '--pele-bold-weight',
      '--pele-error',
    ]);
    const used = new Set<string>();
    for (const source of Object.values(DIAGRAMS)) {
      const svg = vi.mocked(pele.render).getMockImplementation()!(source, {}).svg;
      for (const match of svg.matchAll(/var\((--pele-[a-z0-9-]+)/g)) {
        if (match[1]) used.add(match[1]);
      }
    }
    const css = readFileSync(
      join(import.meta.dirname, '../../../../../../styles/mermaid-canvas.css'),
      'utf8',
    );
    const rule = css.match(/^\.cm-mermaid-canvas \{([\s\S]*?)^\}/m)?.[1] ?? '';
    const declared = new Set([...rule.matchAll(/^\s*(--pele-[a-z0-9-]+):/gm)].map((m) => m[1]));
    const missing = [...used].filter((variable) => !unmapped.has(variable) && !declared.has(variable));
    expect(used.size).toBeGreaterThan(8);
    expect(missing).toEqual([]);
  });
});

describe('mountMermaidCanvas, fullscreen & CodeMirror BlockWidget', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test('fits sub-0.01 tall diagrams, refits on ResizeObserver, and updates errors/SVGs in place', () => {
    expect(MERMAID_CANVAS_HEIGHT).toBe(480);
    let viewportWidth = 640;
    const viewportHeight = 480;
    let resizeCallback = null as (() => void) | null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { resizeCallback = cb; }
      observe(): void {}
      disconnect(): void {}
    });
    const size = (el: HTMLElement, value: number) =>
      el.classList.contains('cm-mermaid-canvas-viewport') ? value : 0;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return size(this, viewportWidth);
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return size(this, viewportHeight);
    });

    const host = document.createElement('div');
    const handle = mountMermaidCanvas(host, {
      diagram: { kind: 'error', message: 'Parse error: <img src=x onerror="alert(1)">' },
      ariaLabel: 'Mermaid diagram',
    });
    expect(host.querySelector('.cm-mermaid-canvas-error')?.getAttribute('role')).toBe('status');
    expect(host.querySelector('img')).toBeNull();

    // Very tall diagram requiring fitZoom ≈ 0.00466 (below 0.01) fits completely inside 480px.
    handle.updateSource({ kind: 'svg', svg: '<svg class="pele"></svg>', width: 1039, height: 96_064 }, 'tall');
    const tallSvg = host.querySelector<SVGSVGElement>('svg')!;
    expect(Number.parseFloat(tallSvg.style.height)).toBeCloseTo(480 - 32);

    // Small diagram fits to 608px at 640px viewport, then refits to 288px when resized to 320px.
    handle.updateSource({ kind: 'svg', svg: '<svg class="pele"></svg>', width: 200, height: 100 }, 'small');
    const smallSvg = host.querySelector<SVGSVGElement>('svg')!;
    expect(Number.parseFloat(smallSvg.style.width)).toBeCloseTo(640 - 32);
    viewportWidth = 320;
    resizeCallback?.();
    expect(Number.parseFloat(smallSvg.style.width)).toBeCloseTo(320 - 32);
    handle.destroy();
  });

  test('traps Tab and Shift+Tab inside fullscreen overlay and Escape closes it', async () => {
    const outsideButton = document.createElement('button');
    document.body.append(outsideButton);
    outsideButton.focus();

    openMermaidFullscreen('~~~mermaid\nflowchart LR\n  A --> B\n~~~', 'Mermaid diagram');
    const overlay = document.querySelector<HTMLElement>('.cm-mermaid-fullscreen')!;
    expect(overlay.querySelector('svg.pele-flowchart')).not.toBeNull();

    for (let step = 0; step < 6; step += 1) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      expect(overlay.contains(document.activeElement)).toBe(true);
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    expect(overlay.contains(document.activeElement)).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.activeElement).toBe(outsideButton);
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(document.querySelector('.cm-mermaid-fullscreen')).toBeNull();
    outsideButton.remove();
  });

  test('renders closed fence in CodeMirror, reuses DOM on edit, refreshes fullscreen source, and leaves unclosed fence as source', async () => {
    const makeView = (doc: string) => {
      const parent = document.createElement('div');
      document.body.append(parent);
      let state = EditorState.create({
        doc,
        extensions: [markdown({ base: markdownLanguage, extensions: [GFM] }), blockWidgets(true)],
        selection: EditorSelection.single(0),
      });
      ensureSyntaxTree(state, state.doc.length, 10_000);
      state = state.update({}).state;
      const view = new EditorView({ parent, state });
      return { view, cleanup: () => { view.destroy(); parent.remove(); } };
    };

    const unclosed = makeView('before\n```mermaid\nflowchart LR\n  A --> B');
    expect(unclosed.view.dom.querySelector('.cm-mermaid-widget')).toBeNull();
    unclosed.cleanup();

    const fence = '```mermaid\nflowchart LR\n  A --> B\n```';
    const live = makeView(`intro\n${fence}\noutro`);
    const widget = live.view.dom.querySelector('.cm-mermaid-widget');
    expect(widget?.querySelector('svg.pele-flowchart')).not.toBeNull();

    const bodyFrom = live.view.state.doc.toString().indexOf('flowchart');
    live.view.dispatch({
      changes: { from: bodyFrom, to: bodyFrom + 'flowchart LR\n  A --> B'.length, insert: 'pie\n  "A" : 1' },
    });
    ensureSyntaxTree(live.view.state, live.view.state.doc.length, 10_000);
    live.view.dispatch({});
    const after = live.view.dom.querySelector('.cm-mermaid-widget');
    expect(after).toBe(widget);
    expect(after?.querySelector('svg.pele-pie')).not.toBeNull();

    after?.querySelector<HTMLButtonElement>('button[aria-label="Open in fullscreen"]')?.click();
    const fullscreen = document.querySelector('.cm-mermaid-fullscreen');
    expect(fullscreen?.querySelector('svg.pele-pie')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await new Promise((resolve) => setTimeout(resolve, 260));
    live.cleanup();
  });
});
