#!/usr/bin/env node
// Quiet setup only. Root coordinates ownership; never run alongside an owning native host.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStagedChild } from '../build/studio-stage-child.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(repo, 'packages/studio/package.json'));
const { encode, decode } = require('fast-png'); // Existing installed studio PNG encoder.
const Y = require('yjs');
const engine = '1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c';
const args = process.argv.slice(2);
const names = ['--runtime', '--canvases-root', '--evidence-root'];
assert.equal(args.length, 6, 'Use --runtime <staged> --canvases-root <existing> --evidence-root <new>.');
const options = Object.fromEntries(names.map((name, i) => {
  assert.equal(args[i * 2], name); assert.ok(path.isAbsolute(args[i * 2 + 1]));
  return [name, args[i * 2 + 1]];
}));
async function ordinary(directory) {
  assert.ok((await lstat(directory)).isDirectory());
  assert.ok(!(await lstat(directory)).isSymbolicLink());
  assert.equal(await realpath(directory), path.resolve(directory), 'Use canonical directories without symlinks.');
  return directory;
}
const runtime = await ordinary(options['--runtime']);
const canvases = await ordinary(options['--canvases-root']);
const evidence = options['--evidence-root'];
await ordinary(path.dirname(evidence));
await mkdir(evidence, { mode: 0o700 }); // Existing evidence is never replaced.
const blobDir = path.join(evidence, 'blobs');
await mkdir(blobDir, { mode: 0o700 });
const child = startStagedChild(runtime, blobDir);
const clientId = `qa_${randomUUID()}`;
const actor = 'agent:mcp:canvas-performance-fixture';
const person = 'person:canvas-performance-fixture';
const fixtures = [];
const hash = bytes => createHash('sha1').update(bytes).digest('hex');
async function open(projectDir, wiringDir) {
  return child.request('project.open', { projectDir, wiringDir, blobDir, clientId, actor: person });
}
function verify(opened, expected, images) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(opened.update, 'base64'));
    const nodes = [...doc.getMap('nodes').values()];
    const shapes = nodes.filter(node => node.get('type') === 'RECTANGLE');
    assert.equal(doc.getArray('pages').length, 1);
    assert.equal(shapes.length, expected);
    assert.equal(doc.getMap('media').size, images ? 200 : 0);
    const imageHashes = new Set(shapes.flatMap(node => (node.get('fills') ?? [])
      .filter(fill => fill.type === 'IMAGE').map(fill => fill.imageHash)));
    assert.equal(imageHashes.size, images ? 200 : 0);
    assert.equal(opened.conflict.mergeConflicts.length, 0);
  } finally { doc.destroy(); }
}
async function setup(images) {
  const kind = images ? 'images' : 'nodes';
  const slug = `qa-perf-${kind}-${randomUUID()}`;
  const projectDir = path.join(canvases, slug);
  const wiringDir = path.join(evidence, `${kind}-wiring`);
  await mkdir(projectDir, { mode: 0o700 });
  await mkdir(wiringDir, { mode: 0o700 });
  const { projectId } = await child.request('project.create', { projectDir, title: `QA performance ${kind}` });
  await open(projectDir, wiringDir);
  const call = (op, data = {}) => child.request(op, { projectId, ...data });
  const media = [];
  if (images) {
    const distinct = new Set();
    for (let index = 0; index < 200; index++) {
      const pixels = new Uint8Array(128 * 128 * 4);
      for (let pixel = 0; pixel < 128 * 128; pixel++) {
        pixels[pixel * 4] = index;
        pixels[pixel * 4 + 1] = pixel % 128;
        pixels[pixel * 4 + 2] = Math.floor(pixel / 128);
        pixels[pixel * 4 + 3] = 255;
      }
      const png = encode({ width: 128, height: 128, channels: 4, depth: 8, data: pixels });
      const decoded = decode(png);
      assert.equal(decoded.width, 128); assert.equal(decoded.height, 128);
      const digest = hash(png);
      assert.ok(!distinct.has(digest)); distinct.add(digest);
      const folder = path.join(projectDir, 'media', digest.slice(0, 2));
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await writeFile(path.join(folder, `${digest}.png`), png, { flag: 'wx', mode: 0o600 });
      await call('media.register', { hash: digest, ext: 'png', mime: 'image/png', bytes: png.length,
        width: 128, height: 128, source: 'imported' });
      media.push({ hash: digest, bytes: png.length, width: 128, height: 128 });
    }
    for (let row = 0; row < 10; row++) {
      await call('media.place', { clientId, actor: person, hashes: media.slice(row * 20, row * 20 + 20).map(item => item.hash),
        at: { x: 40, y: 40 + row * 152 } });
    }
  } else {
    for (let offset = 0; offset < 2000; offset += 100) {
      const jsx = Array.from({ length: 100 }, (_, i) => {
        const index = offset + i;
        return `<Rectangle name="Shape ${index + 1}" x={${40 + index % 50 * 64}} y={${40 + Math.floor(index / 50) * 64}} width={48} height={48} background="#6895bc" />`;
      }).join('');
      await call('tool.call', { actor, tool: 'render', args: { jsx: `<>${jsx}</>` } });
    }
  }
  // Dispose flushes canonical files. Reload through the same production host before acceptance.
  await call('project.close', { clientId });
  await call('project.unload');
  const reopened = await open(projectDir, wiringDir);
  verify(reopened, images ? 200 : 2000, images);
  const missing = await call('media.missing');
  assert.deepEqual(missing.hashes, []);
  await call('project.close', { clientId });
  await call('project.unload');
  const manifestBytes = await readFile(path.join(projectDir, 'canvas.json'));
  const manifest = JSON.parse(manifestBytes);
  const pages = [];
  for (const page of manifest.pages) {
    assert.ok(/^pages\/[a-zA-Z0-9_.-]+\.jsonl$/.test(page.file));
    const bytes = await readFile(path.join(projectDir, page.file));
    assert.equal(bytes.toString().trim().split('\n').length, (images ? 200 : 2000) + 1);
    pages.push({ file: page.file, sha1: hash(bytes) });
  }
  fixtures.push({ kind, projectId, slug, projectDir, nodes: images ? 200 : 2000,
    manifestSha1: hash(manifestBytes), pages, media });
}
try {
  const ready = await child.ready;
  assert.equal(ready.engine, engine);
  await setup(false);
  await setup(true);
  const exitCode = await child.shutdown();
  assert.equal(exitCode, 0);
  await writeFile(path.join(evidence, 'fixture-manifest.json'), JSON.stringify({
    schema: 1, engine, runtime, createdAt: new Date().toISOString(), fixtures,
  }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.info(JSON.stringify({ manifest: path.join(evidence, 'fixture-manifest.json'), fixtures: fixtures.map(({ kind, slug, nodes }) => ({ kind, slug, nodes })) }));
} catch (error) {
  await child.stop().catch(() => undefined);
  // Retain partial fixture/evidence directories, including every failure; never delete user data.
  await writeFile(path.join(evidence, 'setup-failed.txt'), 'Fixture setup failed. Inspect retained host diagnostics.\n', { flag: 'wx', mode: 0o600 });
  throw error;
}
