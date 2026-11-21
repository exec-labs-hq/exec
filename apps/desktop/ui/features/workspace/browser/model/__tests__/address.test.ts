import { describe, expect, it } from 'vitest';

import { resolveAddress } from '../address.js';

describe('resolveAddress', () => {
  it.each([
    ['hi', 'https://www.google.com/search?q=hi'],
    ['hello world', 'https://www.google.com/search?q=hello%20world'],
    ['what is 2+2?', 'https://www.google.com/search?q=what%20is%202%2B2%3F'],
    ['localhost:3000 dev', 'https://www.google.com/search?q=localhost%3A3000%20dev'],
    ['javascript:alert(1)', 'https://www.google.com/search?q=javascript%3Aalert(1)'],
  ])('searches for %j', (input, expected) => {
    expect(resolveAddress(input)).toBe(expected);
  });

  it.each([
    'https://example.com/a?b=1', 'http://localhost:3000', 'about:blank', 'example.com', 'www.example.com/path?x=1',
    'localhost', 'localhost:5173/app', '127.0.0.1:8080', 'sub.example.co.uk#top',
  ])('keeps %j as an address', (input) => {
    expect(resolveAddress(input)).toBe(input);
  });

  it('trims, and leaves a blank address blank', () => {
    expect(resolveAddress('  example.com  ')).toBe('example.com');
    expect(resolveAddress('   ')).toBe('');
  });
});
