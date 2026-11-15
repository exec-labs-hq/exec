import { createRequire } from 'node:module';

const require = createRequire(new URL('../../packages/core/package.json', import.meta.url));
const js = require('@eslint/js');
const tseslint = require('typescript-eslint');

const noopRule = { create: () => ({}) };

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'src-tauri/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
    },
    plugins: {
      'react-hooks': { rules: { 'exhaustive-deps': noopRule, 'rules-of-hooks': noopRule } },
      react: { rules: { 'no-array-key': noopRule } },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true },
      ],
      '@typescript-eslint/ban-ts-comment': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-control-regex': 'off',
      'no-unsafe-finally': 'off',
      'no-useless-assignment': 'off',
      'prefer-const': 'off',
      'preserve-caught-error': 'off',
    },
  },
  {
    files: ['ui/**/*.{ts,tsx}'],
    ignores: ['ui/**/__tests__/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/packages/core/src/harness-host/**',
                '!**/packages/core/src/harness-host/deadlines.js',
                '**/packages/core/src/voice-input/**',
                '!**/packages/core/src/voice-input/talkKeys.js',
                '**/packages/core/src/voice/**',
                '!**/packages/core/src/voice/characters.js',
                '**/packages/core/src/diagnostics/**',
              ],
              allowTypeImports: true,
              message: 'Desktop UI may only import type declarations (or reviewed pure constants) from privileged Core hosts; shared runtime code must live in @exec-core/exec-ui or exec-protocol.',
            },
            {
              group: ['**/packages/core/src/exec-ui/**'],
              message: 'Import the shared exec-ui language through @exec-core/exec-ui rather than relative cross-package paths.',
            },
          ],
        },
      ],
    },
  },
);
