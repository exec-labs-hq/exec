import { createRequire } from 'node:module';

const require = createRequire(new URL('../core/package.json', import.meta.url));
const js = require('@eslint/js');
const tseslint = require('typescript-eslint');

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'packages/*/dist/**',
      'packages/scene-graph/**',
      'packages/core/**',
      'packages/kiwi/**',
      'packages/fig/**',
      'packages/pen/**',
      'packages/design-jsx/**',
      'packages/dom-css/**',
      'packages/emit/**',
      'packages/input/dev/**',
      'packages/host/scripts/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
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
      'no-useless-catch': 'off',
      'prefer-const': 'off',
      'preserve-caught-error': 'off',
    },
  },
);
