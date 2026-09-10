/**
 * Design-system drift guard for the desktop UI.
 * It enforces one Exec visual-value source, one global import per window, and an
 * explicit allowlist for content/art colors that are intentionally not tokens.
 * Run through `npm run design:check`; it reads source only and changes nothing.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const uiRoot = join(appRoot, 'ui');
const canonical = join(uiRoot, 'styles', 'index.css');
const failures = [];

const fail = (message) => failures.push(message);
const sourceExtensions = new Set(['.css', '.html', '.ts', '.tsx']);

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : sourceExtensions.has(extname(path)) ? [path] : [];
  });
}

if (!existsSync(canonical)) fail('missing canonical ui/styles/index.css');

for (const removed of [
  'ui/styles/tokens.css',
  'ui/styles/tailwind.css',
  'src/themes/neutral/neutralTheme.ts',
]) {
  if (existsSync(join(appRoot, removed))) fail(`removed design source returned: ${removed}`);
}

const canonicalSource = existsSync(canonical) ? readFileSync(canonical, 'utf8') : '';
const definedColorUtilities = new Set(
  [...canonicalSource.matchAll(/--color-([\w-]+)\s*:/g)].map((match) => match[1]),
);
for (const contract of [
  "@import 'tailwindcss'",
  '@theme inline',
  "[data-astryx-theme='neutral']",
  "[data-theme='light']",
  '@media (prefers-reduced-motion: reduce)',
]) {
  if (!canonicalSource.includes(contract)) fail(`index.css missing contract: ${contract}`);
}

// A self-referencing custom property computes invalid and can silently erase a
// whole token family, so detect it separately from ordinary aliasing.
for (const match of canonicalSource.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
  const [, name, value] = match;
  if (value.includes(`var(${name})`)) fail(`self-referencing token in index.css: ${name}`);
}

for (const windowName of ['auth', 'console', 'overlay']) {
  const entry = join(uiRoot, windowName, 'main.tsx');
  const source = readFileSync(entry, 'utf8');
  const imports = source.match(/import ['"]\.\.\/styles\/index\.css['"];?/g) ?? [];
  if (imports.length !== 1) {
    fail(`${relative(appRoot, entry)} must import styles/index.css exactly once`);
  }
}

const legacyPattern = /tokens\.css|tailwind\.css|--(?:surface-(?:tint|base|panel|elevated|raised(?:-strong)?)|text-(?:primary|dim)|accent-(?:listen|agent|act)|dur-(?:fade|resize|wake|segment|dock)|ease-(?:resize|wake))/;

// These files paint content, supplied/sample data, or browser-only tooling.
// Their colors do not represent reusable production application chrome.
const literalAllowlist = new Set([
  'ui/styles/index.css',
  'ui/dev/dev.css',
  'ui/shared/dev-harness.ts',
  'ui/console/console-dev-harness.ts',
  'ui/console/editor/monacoTheme.ts',
  'ui/console/RightPanel.tsx',
  'ui/console/workspace-model.ts',
  'ui/shared/cluster/Aura.tsx',
]);
const visualLiteralPattern = /#[\da-fA-F]{3,8}\b|rgba?\s*\(/;

for (const path of walk(uiRoot)) {
  const rel = relative(appRoot, path);
  const source = readFileSync(path, 'utf8');
  if (path !== canonical && legacyPattern.test(source)) {
    fail(`legacy design source/token reference: ${rel}`);
  }
  if (visualLiteralPattern.test(source) && !literalAllowlist.has(rel)) {
    fail(`undocumented visual literal outside index.css: ${rel}`);
  }

  if (extname(path) === '.tsx') {
    const nonColorUtilities = new Set([
      '0', '2', '4', '8', 'auto', 'base', 'black', 'block', 'center', 'clip', 'current',
      // `border-collapse` and `border-separate` are table-layout utilities, not
      // colors. They read like `border-<name>` to the pattern above, which is
      // why they have to be named here alongside `solid` and `dashed`.
      'collapse', 'separate',
      'dashed', 'dotted', 'double', 'ellipsis', 'end', 'inherit', 'inline', 'justify',
      'left', 'lg', 'none', 'normal', 'pill', 'right', 'sm', 'solid', 'start',
      'transcript', 'transparent', 'truncate', 'white', 'wrap', 'xl', 'xs',
    ]);
    const classValuePattern = /className\s*=\s*(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/gs;
    const semanticUtilityPattern = /(?:^|\s)(?:[\w-]+:)*(bg|text|border)-([a-z][\w-]*)/g;
    for (const classValue of source.matchAll(classValuePattern)) {
      const classes = classValue[1] ?? classValue[2] ?? classValue[3] ?? '';
      for (const match of classes.matchAll(semanticUtilityPattern)) {
        const [, family, name] = match;
        if (definedColorUtilities.has(name) || nonColorUtilities.has(name) || /^\d+xl$/.test(name)) continue;
        if (family === 'border' && /^(?:x|y|t|r|b|l)(?:-\d+)?$/.test(name)) continue;
        fail(`undefined semantic color utility in ${rel}: ${family}-${name}`);
      }
    }
  }
}

const adapter = readFileSync(join(uiRoot, 'shared', 'AppTheme.tsx'), 'utf8');
if (!adapter.includes("@astryxdesign/theme-neutral/built")) {
  fail('AppTheme must use the prebuilt Astryx theme (no runtime CSS injection)');
}
if (/#[\da-fA-F]{3,8}\b|rgba?\s*\(|defineTheme\s*\(/.test(adapter)) {
  fail('AppTheme must remain value-free runtime plumbing');
}

if (failures.length > 0) {
  console.error('Design-system check failed:\n');
  failures.forEach((message) => console.error(`  - ${message}`));
  process.exitCode = 1;
} else {
  console.log('Design-system check passed: index.css is the single Exec visual-value source.');
}
