import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DualChannelParser, stripDualChannelTags } from '../src/core/dualChannelParser.js';

test('dual channel parser handles split spoken tags', () => {
  const parser = new DualChannelParser();

  assert.deepEqual(parser.push('<spo'), { spoken: '', screen: '' });
  assert.deepEqual(parser.push('ken>Hello'), { spoken: 'Hello', screen: '' });
  assert.deepEqual(parser.push(', there</spo'), { spoken: ', there', screen: '' });
  assert.deepEqual(parser.push('ken><screen>Details'), { spoken: '', screen: 'Details' });
  assert.deepEqual(parser.flush(), { spoken: '', screen: '' });
});

test('dual channel parser treats untagged text as screen-only', () => {
  const parser = new DualChannelParser();

  assert.deepEqual(parser.push('Full answer without tags.'), {
    spoken: '',
    screen: 'Full answer without tags.',
  });
  assert.deepEqual(parser.flush(), { spoken: '', screen: '' });
});

test('stripDualChannelTags keeps display text clean', () => {
  assert.equal(
    stripDualChannelTags('<spoken>I found it.</spoken>\n<screen>Details here.</screen>'),
    'I found it.\nDetails here.',
  );
});
