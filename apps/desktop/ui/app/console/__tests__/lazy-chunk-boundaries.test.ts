import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { FORBIDDEN_EAGER_SPECIFIERS, scanEagerForbiddenImports } from './lazy-chunk-graph.js';

function loadViteManualChunks(desktopRoot: string): (id: string) => string | undefined {
  const configPath = path.join(desktopRoot, 'vite.config.ts');
  const source = fs.readFileSync(configPath, 'utf8');
  const sf = ts.createSourceFile(configPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let methodSource = '';
  const findManualChunks = (node: ts.Node) => {
    if (ts.isMethodDeclaration(node) && node.name.getText(sf) === 'manualChunks') {
      methodSource = node.getText(sf);
      return;
    }
    ts.forEachChild(node, findManualChunks);
  };
  findManualChunks(sf);
  expect(methodSource).toContain('manualChunks');
  const { outputText } = ts.transpileModule(`({ ${methodSource} })`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  const { manualChunks } = vm.runInNewContext(outputText) as {
    manualChunks: (id: string) => string | undefined;
  };
  return manualChunks;
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(THIS_DIR, '../../../..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '../..');

const CONSOLE_HTML = path.join(DESKTOP_ROOT, 'ui/console.html');
const AUTH_HTML = path.join(DESKTOP_ROOT, 'ui/auth/index.html');
const ENTRY_FILES = [
  path.join(DESKTOP_ROOT, 'ui/app/console/client.tsx'),
  path.join(DESKTOP_ROOT, 'ui/auth/main.tsx'),
] as const;

describe('3D motion cold-boot isolation', () => {
  const TIMELINE = path.join(DESKTOP_ROOT, 'ui/features/studio/timeline/components');
  const SCENE3D_RULE = FORBIDDEN_EAGER_SPECIFIERS.filter((r) => r.label.startsWith('3D scene UI'));

  it('keeps the Scene3D editor, inspector, and preset picker out of every static Studio dock import', () => {
    expect(SCENE3D_RULE).toHaveLength(1);
    const entries = ['DockShell.tsx', 'TimelineInspectorPanel.tsx', 'DockSceneHost.tsx'].map((f) => path.join(TIMELINE, f));
    const result = scanEagerForbiddenImports(entries, DESKTOP_ROOT, REPO_ROOT, SCENE3D_RULE);
    expect(result.visitedCount).toBeGreaterThan(10);
    expect(result.violations).toEqual([]);
  });

  it('loads each Scene3D surface through a dynamic import so 2D-only sessions never fetch it', () => {
    const lazy = fs.readFileSync(path.join(TIMELINE, 'Scene3DLazy.tsx'), 'utf8');
    for (const chunk of ['Scene3DEditor', 'Scene3DInspector', 'Scene3DPresetModal']) {
      expect(lazy).toContain(`import('./${chunk}.js')`);
      expect(lazy).toMatch(new RegExp(`import type \\{ ${chunk} \\} from './${chunk}.js'`));
    }
  });

  it('catches a static import of the Scene3D editor', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'exec-lazy-3d-guard-'));
    try {
      const entry = path.join(scratch, 'scene3d-entry.ts');
      fs.writeFileSync(entry, `import ${JSON.stringify(path.join(TIMELINE, 'Scene3DEditor.js'))};\n`);
      const result = scanEagerForbiddenImports([entry], DESKTOP_ROOT, REPO_ROOT, SCENE3D_RULE);
      expect(result.violations.join('\n')).toMatch(/3D scene UI/);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe('Slice 3 eager desktop module graph ratchet', () => {
  it('never statically reaches Monaco, xterm, PDF.js, KaTeX, Mermaid, CanvasKit, Studio core/input, or Video runtimes from console or auth entries', () => {
    expect(fs.readFileSync(CONSOLE_HTML, 'utf8')).toContain('src="./app/console/client.tsx"');
    expect(fs.readFileSync(AUTH_HTML, 'utf8')).toContain('src="./main.tsx"');

    for (const entry of ENTRY_FILES) {
      expect(fs.existsSync(entry)).toBe(true);
    }

    const result = scanEagerForbiddenImports(ENTRY_FILES, DESKTOP_ROOT, REPO_ROOT);
    expect(result.visitedCount).toBeGreaterThan(50);
    expect(result.violations).toEqual([]);
  });

  it('catches an entrypoint that statically imports gsap, @hyperframes/player, exec-video, or @exec-studio/video', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'exec-lazy-video-guard-'));
    try {
      const cases = [
        { name: 'gsap-entry.ts', code: "import gsap from 'gsap';\nexport const x = gsap;\n", expected: /gsap/i },
        {
          name: 'player-entry.ts',
          code: "import '@hyperframes/player';\nexport const x = 1;\n",
          expected: /@hyperframes\/player/i,
        },
        {
          name: 'exec-video-entry.ts',
          code: "import { EXEC_VIDEO_PACKAGE } from 'exec-video';\nexport const x = EXEC_VIDEO_PACKAGE;\n",
          expected: /exec-video/i,
        },
        {
          name: 'studio-video-entry.ts',
          code: "import '@exec-studio/video';\nexport const x = 1;\n",
          expected: /@exec-studio\/video/i,
        },
        {
          name: 'editor-source-entry.ts',
          code: `import ${JSON.stringify(path.join(REPO_ROOT, 'packages/editor/src/index.ts'))};\n`,
          expected: /packages\/editor\/src/i,
        },
        {
          name: 'video-dock-barrel-entry.ts',
          code: `import * as dock from ${JSON.stringify(path.join(DESKTOP_ROOT, 'ui/features/studio/timeline/video-dock-public.js'))};\nexport const x = dock;\n`,
          expected: /timeline|video-dock-public/i,
        },
        {
          name: 'timeline-dock-component-entry.ts',
          code: `import * as shell from ${JSON.stringify(path.join(DESKTOP_ROOT, 'ui/features/studio/timeline/components/DockShell.js'))};\nexport const x = shell;\n`,
          expected: /timeline|DockShell/i,
        },
        {
          name: 'player-surface-entry.ts',
          code: `import * as player from ${JSON.stringify(path.join(DESKTOP_ROOT, 'ui/features/studio/timeline/components/PlayerSurface.js'))};\nexport const x = player;\n`,
          expected: /timeline|PlayerSurface/i,
        },
        {
          name: 'player-popout-barrel-entry.ts',
          code: `import * as popout from ${JSON.stringify(path.join(DESKTOP_ROOT, 'ui/features/studio/timeline/player-popout-public.js'))};\nexport const x = popout;\n`,
          expected: /timeline|player-popout-public/i,
        },
        {
          name: 'player-popout-component-entry.ts',
          code: `import * as popout from ${JSON.stringify(path.join(DESKTOP_ROOT, 'ui/features/studio/timeline/components/PlayerPopout.js'))};\nexport const x = popout;\n`,
          expected: /timeline|PlayerPopout/i,
        },
        {
          name: 'export-panel-component-entry.ts',
          code: `import * as panel from ${JSON.stringify(path.join(DESKTOP_ROOT, 'ui/features/studio/timeline/components/export/ExportPanel.js'))};\nexport const x = panel;\n`,
          expected: /timeline|ExportPanel/i,
        },
        {
          name: 'export-viewer-component-entry.ts',
          code: `import * as viewer from ${JSON.stringify(path.join(DESKTOP_ROOT, 'ui/features/studio/timeline/components/export/ExportViewer.js'))};\nexport const x = viewer;\n`,
          expected: /timeline|ExportViewer/i,
        },
      ] as const;

      for (const testCase of cases) {
        const entry = path.join(scratch, testCase.name);
        fs.writeFileSync(entry, testCase.code);
        const result = scanEagerForbiddenImports([entry], DESKTOP_ROOT, REPO_ROOT);
        expect(result.violations.length, `Expected violation for ${testCase.name}`).toBeGreaterThan(0);
        expect(result.violations.join('\n')).toMatch(testCase.expected);
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('normalizes Windows backslash module IDs in vite.config.ts manualChunks', () => {
    const manualChunks = loadViteManualChunks(DESKTOP_ROOT);

    expect(manualChunks('C:\\repo\\node_modules\\react\\index.js')).toBe('react-vendor');
    expect(manualChunks('C:\\repo\\node_modules\\monaco-editor\\esm\\vs\\editor\\editor.api.js')).toBe('vendor-monaco');
    expect(manualChunks('C:\\repo\\node_modules\\@xterm\\xterm\\lib\\xterm.mjs')).toBe('vendor-xterm');
    expect(manualChunks('C:\\repo\\node_modules\\pdfjs-dist\\build\\pdf.mjs')).toBe('vendor-pdfjs');
    expect(manualChunks('C:\\repo\\node_modules\\katex\\dist\\katex.mjs')).toBe('vendor-katex');
    expect(manualChunks('C:\\repo\\node_modules\\pele\\dist\\index.js')).toBe('vendor-mermaid');
    expect(manualChunks('C:\\repo\\node_modules\\canvaskit-wasm\\bin\\canvaskit.js')).toBe('studio-engine');
    expect(manualChunks('C:\\repo\\node_modules\\yoga-layout\\dist\\src\\index.js')).toBe('studio-engine');
    expect(manualChunks('C:\\repo\\node_modules\\@hyperframes\\player\\dist\\hyperframes-player.js')).toBe(
      'vendor-video-player',
    );
    expect(manualChunks('C:\\repo\\node_modules\\@hyperframes\\core\\dist\\index.js')).toBe('vendor-video-player');
    expect(manualChunks('C:\\repo\\node_modules\\gsap\\dist\\gsap.min.js')).toBe('vendor-video-player');
  });
});
