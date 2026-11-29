// Pre-commit check manifest: one entry per static-analysis step that CI enforces.
//
// Each `command` is copied from the CI workflow named in `ci` (checks.test.mjs fails if the
// workflow stops containing it), so a commit that passes here passes the same lint in CI.
// Tests are intentionally absent: they are slow and belong to `agent-verify`.
//
// Fields: id, match (staged-file pattern that selects the check), cwd, command, args,
// ci (workflow file holding the authoritative command), env (extra environment),
// failOnOutput (the tool reports problems on stdout and exits 0, e.g. gofmt -l).

const TS = String.raw`\.(?:ts|tsx|js|mjs|cjs|json)$`;
const RS = String.raw`(?:\.rs|Cargo\.toml|Cargo\.lock|rustfmt\.toml|clippy\.toml)$`;
const METRICS = String.raw`^(?:scripts/metrics/|packages/runtime-metrics/|packages/core/src/metrics/|services/api/internal/metrics/|apps/desktop/(?:ui/platform|src-tauri/src)/metrics/|.*(?:[Mm]etrics[^/]*|catalog_gen|catalog\.generated)\.(?:go|rs|ts|tsx|mjs|json)$)`;

// Same override as `without_packaging_inputs` in scripts/agents/agent-verify: lints never need
// the staged release sidecars, and sharing one Tauri configuration reuses one Cargo build.
const TAURI_LINT_ENV = {
  TAURI_CONFIG: '{"bundle":{"externalBin":[],"resources":{"resources/exec-harness":null,"resources/exec-notify.app":null,"resources/exec-media.app":null,"resources/linux-runner":null}}}',
};

const DESKTOP_FEATURES = ['--features', 'exec-daemon/remote-test-harness'];
const CLIPPY_DENY = ['--', '-D', 'warnings', '-D', 'clippy::all'];

function rust(prefix, cwd, ci, clippyArgs, env = {}) {
  const match = `^${prefix}/.*${RS}`;
  return [
    { id: `${ci}-fmt`, match, cwd, command: 'cargo', args: ['fmt', '--all', '--', '--check'], ci },
    { id: `${ci}-clippy`, match, cwd, command: 'cargo', args: ['clippy', ...clippyArgs, ...CLIPPY_DENY], ci, env },
  ];
}

const npm = (id, prefix, script, ci, extra = {}) => ({
  id, match: `^${prefix}/.*${TS}`, cwd: prefix, command: 'npm', args: ['run', script], ci, ...extra,
});

export const CHECKS = [
  { id: 'diff-check', match: '.', cwd: '.', command: 'git', args: ['diff', '--cached', '--check'], ci: null },
  { id: 'line-budget', match: '.', cwd: '.', command: 'node', args: ['scripts/agents/check-line-counts.mjs'], ci: null },
  {
    id: 'agent-context', match: String.raw`^(?:AGENTS\.md|CLAUDE\.md|\.agents/|docs/)`, cwd: '.',
    command: 'node', args: ['scripts/agents/validate-agent-context.mjs'], ci: null,
  },
  {
    id: 'ci-workflows', match: String.raw`^(?:\.github/workflows/|scripts/agents/ci-workflows)`, cwd: 'apps/desktop',
    command: 'node', args: ['--test', '../../scripts/agents/ci-workflows.test.mjs'], ci: 'desktop-ui',
  },
  {
    id: 'metrics-catalog', match: METRICS, cwd: '.',
    command: 'node', args: ['scripts/metrics/generate.mjs', '--check'], ci: 'core',
  },
  {
    id: 'metrics-adapters', match: METRICS, cwd: '.',
    command: 'node', args: ['scripts/metrics/check-adapters.mjs'], ci: 'core',
  },
  {
    id: 'metrics-contract-test', match: METRICS, cwd: '.',
    command: 'node', args: ['--test', 'scripts/metrics/metrics.test.mjs'], ci: 'core',
  },

  npm('core-lint', 'packages/core', 'lint', 'core'),
  npm('core-typecheck', 'packages/core', 'typecheck', 'core'),
  npm('core-protocol', 'packages/core', 'protocol:check', 'core', { match: String.raw`^packages/core/src/.*(?:schema\.json|protocol|contract)` }),
  npm('core-exec-protocol', 'packages/core', 'exec-protocol:check', 'core', { match: String.raw`^packages/core/src/.*(?:schema\.json|protocol|contract)` }),
  npm('desktop-lint', 'apps/desktop', 'lint', 'desktop-ui', { match: `^apps/desktop/(?!src-tauri/|e2e/).*${TS}` }),
  npm('desktop-typecheck', 'apps/desktop', 'typecheck', 'desktop-ui', { match: `^(?:apps/desktop/(?!src-tauri/)|packages/(?:studio|editor)/|packages/core/src/(?:harness-host|exec-protocol|exec-ui)/).*${TS}` }),
  npm('desktop-e2e-lint', 'apps/desktop', 'lint:e2e', 'desktop-e2e', { match: `^apps/desktop/(?:e2e/|playwright\\.config\\.ts$|vitest\\.e2e-contracts\\.config\\.ts$|eslint\\.config\\.mjs$).*${TS}` }),
  npm('desktop-e2e-typecheck', 'apps/desktop', 'typecheck:e2e', 'desktop-e2e', { match: `^(?:apps/desktop/(?:e2e/|playwright\\.config\\.ts$|vitest\\.e2e-contracts\\.config\\.ts$|tsconfig)|packages/(?:studio|editor)/|packages/core/src/(?:harness-host|exec-protocol|exec-ui)/).*${TS}` }),
  npm('studio-lint', 'packages/studio', 'lint', 'studio'),
  npm('studio-typecheck', 'packages/studio', 'typecheck', 'studio', { match: `^packages/(?:studio|editor)/.*${TS}` }),
  npm('video-lint', 'packages/editor', 'lint', 'desktop-ui'),
  npm('video-typecheck', 'packages/editor', 'typecheck', 'desktop-ui'),
  npm('video-vendor', 'packages/editor', 'vendor:check', 'desktop-ui', {
    match: String.raw`^packages/editor/(?:vendor/|vendor\.lock\.json$|scripts/vendor\.mjs$|package(?:-lock)?\.json$)`,
  }),

  {
    id: 'go-fmt', match: String.raw`^services/api/.*\.go$`, cwd: 'services/api',
    command: 'gofmt', args: ['-s', '-l', '.'], ci: 'api', failOnOutput: true,
  },
  {
    id: 'go-vet', match: String.raw`^services/api/.*(?:\.go|go\.mod|go\.sum)$`, cwd: 'services/api',
    command: 'go', args: ['vet', './...'], ci: 'api',
  },
  {
    id: 'go-lint', match: String.raw`^services/api/.*(?:\.go|go\.mod|go\.sum|\.golangci\.yml)$`, cwd: 'services/api',
    command: 'go', args: ['run', 'github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.14.0', 'run', './...'], ci: 'api',
  },

  ...rust('apps/desktop/src-tauri', 'apps/desktop/src-tauri', 'desktop-rust',
    ['--workspace', '--all-targets', '--locked', ...DESKTOP_FEATURES], TAURI_LINT_ENV),
  ...rust('packages/engine', 'packages/engine', 'voice-audio',
    ['--workspace', '--all-targets', '--locked']),
  {
    id: 'metrics-rust-fmt', match: `^packages/runtime-metrics/.*${RS}`, cwd: 'apps/desktop/src-tauri',
    command: 'cargo', args: ['fmt', '--manifest-path', '../../../packages/runtime-metrics/Cargo.toml', '--all', '--', '--check'],
    ci: 'desktop-rust',
  },
  {
    id: 'metrics-rust-clippy', match: `^packages/runtime-metrics/.*${RS}`, cwd: 'apps/desktop/src-tauri',
    command: 'cargo', args: ['clippy', '--manifest-path', '../../../packages/runtime-metrics/Cargo.toml', '--all-targets', '--locked', '--', '-D', 'warnings'],
    ci: 'desktop-rust',
  },
];
