import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(THIS_DIR, '../../../..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '../..');

const CONSOLE_HTML = path.join(DESKTOP_ROOT, 'ui/console.html');
const AUTH_HTML = path.join(DESKTOP_ROOT, 'ui/auth/index.html');
const ENTRY_FILES = [
  path.join(DESKTOP_ROOT, 'ui/app/console/client.tsx'),
  path.join(DESKTOP_ROOT, 'ui/auth/main.tsx'),
] as const;

const STUDIO_PACKAGES = [
  'scene-graph',
  'core',
  'kiwi',
  'fig',
  'pen',
  'design-jsx',
  'dom-css',
  'emit',
  'input',
  'sync',
] as const;

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs'] as const;

const FORBIDDEN_EAGER_SPECIFIERS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'Monaco editor', pattern: /^(monaco-editor|@monaco-editor\/react)(\/|$)/ },
  { label: 'xterm terminal', pattern: /^@xterm\/(xterm|addon-fit|addon-search|addon-web-links)(\/|$)/ },
  { label: 'PDF.js viewer', pattern: /^pdfjs-dist(\/|$)/ },
  { label: 'KaTeX math renderer', pattern: /^katex(\/|$)/ },
  { label: 'Mermaid (pele) diagram renderer', pattern: /^pele(\/|$)/ },
  { label: 'CanvasKit WASM runtime', pattern: /^canvaskit-wasm(\/|$)/ },
  {
    label: 'Studio core / CanvasKit engine',
    pattern: /^(@exec-studio\/core|#core)(\/|$)|packages\/studio\/packages\/core(\/|$)/,
  },
  {
    label: 'Studio input surface runtime',
    pattern: /^(@exec-studio\/input|#input)(\/|$)|packages\/studio\/packages\/input(\/|$)/,
  },
];

function loadDesktopCompilerOptions(): ts.CompilerOptions {
  const configPath = path.join(DESKTOP_ROOT, 'tsconfig.json');
  const parsedConfig = ts.readConfigFile(configPath, ts.sys.readFile);
  if (parsedConfig.error) {
    throw new Error(ts.flattenDiagnosticMessageText(parsedConfig.error.messageText, '\n'));
  }
  const parsed = ts.parseJsonConfigFileContent(parsedConfig.config, ts.sys, DESKTOP_ROOT);
  return parsed.options;
}

function resolveCandidateFile(rawTarget: string): string | null {
  const clean = rawTarget.split('?')[0] ?? rawTarget;
  if (fs.existsSync(clean) && fs.statSync(clean).isFile() && !clean.endsWith('.d.ts')) {
    return path.resolve(clean);
  }
  const stripped = clean.replace(/\.(js|jsx|mjs|mts)$/, '');
  for (const ext of SOURCE_EXTENSIONS) {
    const candidate = `${stripped}${ext}`;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return path.resolve(candidate);
    }
  }
  for (const ext of SOURCE_EXTENSIONS) {
    const indexCandidate = path.join(clean, `index${ext}`);
    if (fs.existsSync(indexCandidate) && fs.statSync(indexCandidate).isFile()) {
      return path.resolve(indexCandidate);
    }
  }
  return null;
}

function resolveWorkspaceAlias(specifier: string): string | null {
  const clean = specifier.split('?')[0] ?? specifier;
  const studioSource = (pkg: string, rel: string): string =>
    path.join(REPO_ROOT, 'packages/studio/packages', pkg, 'src', rel);
  const execUiSource = (rel: string): string =>
    path.join(REPO_ROOT, 'packages/core/src/exec-ui', rel);

  if (clean === '@exec-core/exec-ui') return resolveCandidateFile(execUiSource('index.ts'));
  if (clean.startsWith('@exec-core/exec-ui/')) {
    return resolveCandidateFile(execUiSource(clean.slice('@exec-core/exec-ui/'.length)));
  }
  if (clean === '@exec-studio/dom-css/jsx-runtime') {
    return resolveCandidateFile(studioSource('dom-css', 'import/jsx/runtime.ts'));
  }
  if (clean === '@exec-studio/dom-css/jsx-dev-runtime') {
    return resolveCandidateFile(studioSource('dom-css', 'import/jsx/dev-runtime.ts'));
  }
  if (clean === '@exec-studio/sync/layer-tree') {
    return resolveCandidateFile(studioSource('sync', 'tree/layer-tree.ts'));
  }
  if (clean.startsWith('@exec-studio/sync/tree/')) {
    return resolveCandidateFile(studioSource('sync', `shared-tree/${clean.slice('@exec-studio/sync/tree/'.length)}`));
  }

  for (const pkg of STUDIO_PACKAGES) {
    if (clean === `@exec-studio/${pkg}`) {
      return resolveCandidateFile(studioSource(pkg, 'index.ts'));
    }
    if (clean.startsWith(`@exec-studio/${pkg}/`)) {
      return resolveCandidateFile(studioSource(pkg, clean.slice(`@exec-studio/${pkg}/`.length)));
    }
    if (clean.startsWith(`#${pkg}/`)) {
      return resolveCandidateFile(studioSource(pkg, clean.slice(`#${pkg}/`.length)));
    }
  }
  return null;
}

function resolveImportToSource(
  specifier: string,
  containingFile: string,
  compilerOptions: ts.CompilerOptions,
): string | null {
  const aliased = resolveWorkspaceAlias(specifier);
  if (aliased) return aliased;

  const clean = specifier.split('?')[0] ?? specifier;
  if (clean.startsWith('.')) {
    const relCandidate = resolveCandidateFile(path.resolve(path.dirname(containingFile), clean));
    if (relCandidate) return relCandidate;
  }

  const tsResolved = ts.resolveModuleName(clean, containingFile, compilerOptions, ts.sys)
    .resolvedModule?.resolvedFileName;
  if (!tsResolved) return null;

  const normalized = path.resolve(tsResolved);
  if (!normalized.endsWith('.d.ts')) return normalized;
  if (normalized.includes(`${path.sep}node_modules${path.sep}`)) return normalized;

  // Map workspace declaration outputs (e.g. dist/*.d.ts) back to src/*.ts(x) so walking never truncates.
  const withoutDts = normalized.replace(/\.d\.ts$/, '');
  const sibling = resolveCandidateFile(withoutDts);
  if (sibling) return sibling;
  const distSwapped = withoutDts.replace(`${path.sep}dist${path.sep}`, `${path.sep}src${path.sep}`);
  return resolveCandidateFile(distSwapped) ?? normalized;
}

interface StaticValueImportEdge {
  specifier: string;
  line: number;
}

function collectStaticValueImports(filePath: string, sourceText: string): StaticValueImportEdge[] {
  const kind = filePath.endsWith('.tsx') || filePath.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, kind);
  const edges: StaticValueImportEdge[] = [];

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      if (stmt.importClause?.isTypeOnly) continue;
      if (
        stmt.importClause?.namedBindings &&
        ts.isNamedImports(stmt.importClause.namedBindings) &&
        !stmt.importClause.name &&
        stmt.importClause.namedBindings.elements.length > 0 &&
        stmt.importClause.namedBindings.elements.every((el) => el.isTypeOnly)
      ) {
        continue;
      }
      if (ts.isStringLiteralLike(stmt.moduleSpecifier)) {
        const line = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
        edges.push({ specifier: stmt.moduleSpecifier.text, line });
      }
    } else if (ts.isExportDeclaration(stmt)) {
      if (stmt.isTypeOnly || !stmt.moduleSpecifier) continue;
      if (
        stmt.exportClause &&
        ts.isNamedExports(stmt.exportClause) &&
        stmt.exportClause.elements.length > 0 &&
        stmt.exportClause.elements.every((el) => el.isTypeOnly)
      ) {
        continue;
      }
      if (ts.isStringLiteralLike(stmt.moduleSpecifier)) {
        const line = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
        edges.push({ specifier: stmt.moduleSpecifier.text, line });
      }
    }
  }

  return edges;
}

describe('Slice 3 eager desktop module graph ratchet', () => {
  it('never statically reaches Monaco, xterm, PDF.js, KaTeX, Mermaid, CanvasKit, or Studio core/input from console or auth entries', () => {
    expect(fs.readFileSync(CONSOLE_HTML, 'utf8')).toContain('src="./app/console/client.tsx"');
    expect(fs.readFileSync(AUTH_HTML, 'utf8')).toContain('src="./main.tsx"');

    const compilerOptions = loadDesktopCompilerOptions();
    const visited = new Set<string>();
    const violations: string[] = [];

    const walk = (filePath: string, chain: string[]): void => {
      const normalized = path.resolve(filePath);
      if (visited.has(normalized)) return;
      if (!fs.existsSync(normalized) || normalized.includes(`${path.sep}node_modules${path.sep}`)) return;
      if (!/\.(ts|tsx|mts|js|jsx|mjs)$/.test(normalized) || normalized.endsWith('.d.ts')) return;
      visited.add(normalized);

      const sourceText = fs.readFileSync(normalized, 'utf8');
      const relCurrent = path.relative(REPO_ROOT, normalized);

      for (const edge of collectStaticValueImports(normalized, sourceText)) {
        const cleanSpecifier = edge.specifier.split('?')[0] ?? edge.specifier;
        const nextChain = [...chain, `${relCurrent}:${edge.line} -> "${edge.specifier}"`];

        for (const rule of FORBIDDEN_EAGER_SPECIFIERS) {
          if (rule.pattern.test(cleanSpecifier)) {
            violations.push(`[${rule.label}] ${nextChain.join(' => ')}`);
          }
        }

        const resolved = resolveImportToSource(edge.specifier, normalized, compilerOptions);
        if (!resolved) continue;

        const posixTarget = resolved.split(path.sep).join('/');
        for (const rule of FORBIDDEN_EAGER_SPECIFIERS) {
          if (rule.pattern.test(posixTarget)) {
            violations.push(`[${rule.label}] ${nextChain.join(' => ')} (${posixTarget})`);
          }
        }

        walk(resolved, nextChain);
      }
    };

    for (const entry of ENTRY_FILES) {
      expect(fs.existsSync(entry)).toBe(true);
      walk(entry, []);
    }

    expect(visited.size).toBeGreaterThan(50);
    expect(violations).toEqual([]);
  });

  it('normalizes Windows backslash module IDs in vite.config.ts manualChunks', () => {
    const configPath = path.join(DESKTOP_ROOT, 'vite.config.ts');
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

    expect(manualChunks('C:\\repo\\node_modules\\react\\index.js')).toBe('react-vendor');
    expect(manualChunks('C:\\repo\\node_modules\\monaco-editor\\esm\\vs\\editor\\editor.api.js')).toBe('vendor-monaco');
    expect(manualChunks('C:\\repo\\node_modules\\@xterm\\xterm\\lib\\xterm.mjs')).toBe('vendor-xterm');
    expect(manualChunks('C:\\repo\\node_modules\\pdfjs-dist\\build\\pdf.mjs')).toBe('vendor-pdfjs');
    expect(manualChunks('C:\\repo\\node_modules\\katex\\dist\\katex.mjs')).toBe('vendor-katex');
    expect(manualChunks('C:\\repo\\node_modules\\pele\\dist\\index.js')).toBe('vendor-mermaid');
    expect(manualChunks('C:\\repo\\node_modules\\canvaskit-wasm\\bin\\canvaskit.js')).toBe('studio-engine');
    expect(manualChunks('C:\\repo\\node_modules\\yoga-layout\\dist\\src\\index.js')).toBe('studio-engine');
  });
});
