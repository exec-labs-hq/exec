import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

test('legacy behavior tests can load UI modules that import real stylesheets', async () => {
  const stylesheet = new URL('../ui/features/home/components/AnimatedExecWordmark.css', import.meta.url);
  await assert.doesNotReject(import(stylesheet.href));
  await assert.doesNotReject(import('@xterm/xterm/css/xterm.css'));
});

test('missing stylesheet and JavaScript modules remain import errors', async () => {
  for (const extension of ['css', 'js']) {
    const missing = new URL(`../ui/__missing_legacy_loader_fixture__.${extension}`, import.meta.url);
    await assert.rejects(import(missing.href), { code: 'ERR_MODULE_NOT_FOUND' });
  }
});

test('the test hook does not change stylesheet imports outside the desktop UI', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'exec-legacy-loader-'));
  try {
    const outsideStyle = join(directory, 'outside.css');
    await writeFile(outsideStyle, 'body { display: block; }');
    await assert.rejects(import(pathToFileURL(outsideStyle).href), { code: 'ERR_UNKNOWN_FILE_EXTENSION' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
