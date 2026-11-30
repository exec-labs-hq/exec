import { expect, test } from 'vitest';
import { styleScope } from '../model/style-scope.js';

test('a saved canvas or video names its own folder and nothing else is editable', () => {
  expect(styleScope({ slug: 'landing' })).toEqual({ surface: 'canvas', slug: 'landing' });
  expect(styleScope({ slug: 'launch', surface: 'editor' })).toEqual({ surface: 'editor', slug: 'launch' });
  expect(styleScope({ slug: 'landing', draft: true })).toBeNull();
  expect(styleScope({ slug: 'landing', readOnly: true })).toBeNull();
});
