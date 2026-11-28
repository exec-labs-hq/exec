/**
 * ESLint flat config for exec-video.
 *
 * Pure TypeScript package: nothing in src/ may import Node built-ins, DOM,
 * React, Tauri, or browser runtime libraries. Vendored files are never linted.
 */

import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const RESTRICTED_RUNTIME_IMPORTS = [
  'node:*',
  'fs', 'path', 'os', 'crypto', 'child_process', 'http', 'https', 'net',
  'stream', 'url', 'util', 'worker_threads', 'module', 'process', 'buffer',
  'events', 'readline', 'zlib', 'vm', 'dns', 'tls', 'dgram', 'assert',
  'react', 'react/*', 'react-dom', 'react-dom/*', '@tauri-apps/*',
  '@hyperframes/*', 'gsap', 'gsap/*', 'three', 'three/*',
];

const RESTRICTED_RUNTIME_GLOBALS = [
  { name: 'window', message: 'src/ must stay pure TypeScript without DOM globals.' },
  { name: 'document', message: 'src/ must stay pure TypeScript without DOM globals.' },
  { name: 'navigator', message: 'src/ must stay pure TypeScript without DOM globals.' },
  { name: 'location', message: 'src/ must stay pure TypeScript without DOM globals.' },
  { name: 'HTMLElement', message: 'src/ must stay pure TypeScript without DOM globals.' },
  { name: 'Element', message: 'src/ must stay pure TypeScript without DOM globals.' },
  { name: 'localStorage', message: 'src/ must stay pure TypeScript without DOM globals.' },
  { name: 'sessionStorage', message: 'src/ must stay pure TypeScript without DOM globals.' },
  { name: 'process', message: 'src/ must stay pure TypeScript without Node globals.' },
  { name: 'Buffer', message: 'src/ must stay pure TypeScript without Node globals.' },
  { name: '__dirname', message: 'src/ must stay pure TypeScript without Node globals.' },
  { name: '__filename', message: 'src/ must stay pure TypeScript without Node globals.' },
  { name: 'require', message: 'src/ must stay pure TypeScript without Node globals.' },
];

const BROWSER_GLOBALS = Object.fromEntries([
  'window', 'document', 'location', 'Blob', 'createImageBitmap', 'setTimeout', 'clearTimeout', 'performance',
].map((name) => [name, 'readonly']));

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'vendor/**'] },

  // Browser-side 3D bridge and realm sources are bundled by esbuild into the optional component.
  { files: ['scripts/motion3d-bridge/**/*.js', 'scripts/motion3d-runtime/**/*.js'], languageOptions: { globals: BROWSER_GLOBALS } },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // Pure shared library: zero Node, DOM, React, Tauri, or runtime vendor imports in src/.
  {
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: RESTRICTED_RUNTIME_IMPORTS,
              message: 'packages/editor/src must stay pure TypeScript with no Node or DOM imports.',
            },
          ],
        },
      ],
      'no-restricted-globals': ['error', ...RESTRICTED_RUNTIME_GLOBALS],
    },
  },

  // Node CLI scripts in scripts/*.mjs run in Node.js.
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
