/**
 * ESLint flat config — Phase 0 quality rails (docs/PLAN.md §5, §6).
 *
 * typescript-eslint recommended (syntax-only — no type-checked rules, so lint
 * stays fast) with pragmatic overrides: rules are relaxed where they fight the
 * established codebase style instead of mass-rewriting working code. The one
 * place the rules TIGHTEN is `src/protocol/` — no `any` may cross a seam.
 * Run via `npm run lint`; CI treats any warning as failure (--max-warnings 0).
 */

import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // generated/vendored trees are never linted (engine/ and traces/ are no
  // longer under this package — see docs/ARCHITECTURE.md — so they drop out)
  { ignores: ['dist/**', 'node_modules/**'] },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    rules: {
      // Event payloads and provider SDK shapes are untyped by design at the
      // edges (`p as Record<string, any>`); the protocol override below is
      // where `any` is actually banned.
      '@typescript-eslint/no-explicit-any': 'off',
      // `_`-prefixed = intentionally unused (e.g. `_prior` in narrators).
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      // `catch {}` = deliberate best-effort (speech, optional SDK loads).
      'no-empty': ['error', { allowEmptyCatch: true }],
      // narration.ts uses createRequire for lazy optional SDK loading.
      '@typescript-eslint/no-require-imports': 'off',
      // `while (true)` queue-drain loops are the codebase's worker idiom.
      'no-constant-condition': ['error', { checkLoops: false }],
    },
  },

  // The seams stay strictly typed: no `any` may cross src/protocol (AGENTS.md).
  {
    files: ['src/protocol/**'],
    rules: { '@typescript-eslint/no-explicit-any': 'error' },
  },

  // Pure declarative view language shared with the browser renderer: zero Node, DOM, React, or host imports.
  {
    files: ['src/exec-ui/**'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'node:*',
                'fs', 'path', 'os', 'crypto', 'child_process', 'http', 'https', 'net', 'stream', 'url', 'util', 'worker_threads',
                'react', 'react/*', 'react-dom', 'react-dom/*', '@tauri-apps/*',
                '../harness-host/*', '../harness-host/**',
                '../voice/*', '../voice/**',
                '../voice-input/*', '../voice-input/**',
                '../diagnostics/*', '../diagnostics/**',
                '../protocol/*', '../protocol/**',
              ],
              message: 'src/exec-ui must stay a pure, zero-dependency language module shared by Core and Desktop.',
            },
          ],
        },
      ],
    },
  },

  // Node CLI scripts in scripts/*.mjs run in Node.js (process, console, timers, URL).
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        Buffer: 'readonly',
        URL: 'readonly',
        clearTimeout: 'readonly',
        console: 'readonly',
        process: 'readonly',
        setTimeout: 'readonly',
      },
    },
  },
);
