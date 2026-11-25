import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build, createServer } from '../../apps/desktop/node_modules/vite/dist/node/index.js';
import ts from '../../apps/desktop/node_modules/typescript/lib/typescript.js';
import { studioAliases, studioAssets } from '../../apps/desktop/config/vite/studio.ts';
import { guardStudioVideoSandbox } from '../../apps/desktop/config/vite/studio-video-sandbox.ts';
import { listBlocks } from '../../packages/editor/src/blocks/index.ts';

const repository = fileURLToPath(new URL('../..', import.meta.url));
const studio = path.join(repository, 'packages/studio');
const videoVendor = path.join(repository, 'packages/editor/vendor');
const playerBridge = path.join(
  repository,
  'apps/desktop/ui/features/studio/timeline/runtime/player-frame-bridge.js',
);
const faces = [
  'Inter-Regular.ttf', 'Inter-Medium.ttf', 'Inter-SemiBold.ttf',
  'Inter-Bold.ttf', 'Inter-ExtraBold.ttf', 'NotoNaskhArabic-Regular.ttf',
];
const blockIds = listBlocks().map(block => block.id);
assert.equal(blockIds.length, 21, 'expected all 21 live gallery blocks');
const retiredBlockIds = ['agent-relay', 'decision-tree', 'nyt-graph', 'orbit-launch'];
const video = path.join(repository, 'packages/editor');
const licensedFiles = [
  'UPSTREAM.md', 'licenses/Apache-2.0-Hyperframes.txt',
  'licenses/GSAP-Standard-No-Charge-Notice.txt', 'licenses/MIT-PostCSS.txt', 'licenses/MIT-Pretext.txt',
];
const files = new Map([
  ...licensedFiles.map(file => [`studio/video/${file}`, path.join(video, file)]),
  ['studio/canvaskit.wasm', path.join(studio, 'node_modules/canvaskit-wasm/bin/canvaskit.wasm')],
  ['studio/video/player.js', path.join(videoVendor, 'player.js')],
  ['studio/video/hf-runtime.iife.js', path.join(videoVendor, 'hf-runtime.iife.js')],
  ['studio/video/hyperframe.runtime.iife.js', path.join(videoVendor, 'hf-runtime.iife.js')],
  ['studio/video/gsap.min.js', path.join(videoVendor, 'gsap.min.js')],
  ['studio/video/exec-kit.iife.js', path.join(videoVendor, 'exec-kit.iife.js')],
  ['studio/video/player-bridge.js', playerBridge],
  ...blockIds.map(id => [
    `studio/video/blocks/${id}/preview.png`,
    path.join(repository, 'packages/editor/src/blocks', id, 'preview.png'),
  ]),
  ...faces.flatMap(face => [
    [`studio/fonts/${face}`, path.join(studio, 'packages/core/assets', face)],
    [face, path.join(studio, 'packages/core/assets', face)],
  ]),
]);
/** Vite treats port 0 as unset and falls back to 5173, so the test reserves a genuinely free port itself. */
const freePort = () => new Promise((resolve, reject) => {
  const probe = createNetServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(error => (error ? reject(error) : resolve(port)));
  });
});
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const expectedAsset = async source => guardStudioVideoSandbox(path.basename(source), await readFile(source));

test('the owning browser declaration graph excludes privileged packages and shares Vite aliases', () => {
  const desktop = path.join(repository, 'apps/desktop');
  const readConfig = filename => {
    const result = ts.readConfigFile(filename, ts.sys.readFile);
    assert.equal(result.error, undefined);
    return ts.parseJsonConfigFileContent(result.config, ts.sys, path.dirname(filename));
  };
  const engine = readConfig(path.join(studio, 'tsconfig.build.json'));
  const ui = readConfig(path.join(desktop, 'tsconfig.json'));
  assert.deepEqual(engine.errors, []);
  assert.deepEqual(ui.errors, []);
  const allowed = new Set(['scene-graph', 'core', 'kiwi', 'fig', 'pen',
    'design-jsx', 'dom-css', 'emit', 'input', 'sync']);
  const sourceRoot = ts.sys.realpath(path.join(studio, 'packages'));
  const actual = new Set();
  for (const file of ts.createProgram(engine.fileNames, engine.options).getSourceFiles()) {
    const filename = ts.sys.realpath(file.fileName);
    const relative = path.relative(sourceRoot, filename);
    if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
    const name = relative.split(path.sep)[0];
    assert.ok(allowed.has(name), `privileged package entered the browser graph: ${name}`);
    actual.add(name);
  }
  assert.deepEqual(actual, allowed);
  assert.equal(engine.options.emitDeclarationOnly, true);
  assert.equal(engine.options.outDir, path.join(studio, 'dist/declarations'));
  assert.equal(engine.options.tsBuildInfoFile, path.join(studio, 'dist/declarations/.tsbuildinfo'));
  assert.deepEqual(
    ui.projectReferences.map(ref => ref.path),
    [path.join(studio, 'tsconfig.build.json'), path.join(repository, 'packages/editor/tsconfig.build.json')],
  );
  const aliases = studioAliases(repository);
  for (const [name, locations] of Object.entries(ui.options.paths)) {
    const sample = name.replace('*', 'fixture');
    const alias = aliases.find(entry => entry.find.test(sample));
    assert.ok(alias, `missing Vite alias for ${name}`);
    assert.equal(sample.replace(alias.find, alias.replacement),
      path.resolve(desktop, locations[0].replace('*', 'fixture')), name);
  }
});

test('local dev URLs serve expected Studio assets and deny unknown asset paths', { timeout: 30_000 }, async () => {
  const temporary = await realpath(await mkdtemp(path.join(tmpdir(), 'studio-browser-assets-')));
  let server;
  try {
    server = await createServer({
      configFile: false, root: temporary, publicDir: false,
      plugins: [studioAssets(repository)],
      server: { host: '127.0.0.1', port: await freePort(), strictPort: true },
    });
    await server.listen();
    const address = server.httpServer.address();
    assert.equal(typeof address, 'object');
    const base = `http://127.0.0.1:${address.port}`;
    for (const [relative, source] of files) {
      const response = await fetch(`${base}/${relative}`);
      assert.equal(response.status, 200, relative);
      assert.equal(digest(Buffer.from(await response.arrayBuffer())), digest(await expectedAsset(source)), relative);
      const expectedMime = relative.endsWith('.wasm')
        ? 'application/wasm'
        : relative.endsWith('.js')
          ? 'text/javascript'
          : relative.endsWith('.png')
            ? 'image/png'
            : relative.endsWith('.ttf') ? 'font/ttf' : 'text/plain';
      assert.equal(response.headers.get('content-type'), expectedMime, relative);
    }
    const head = await fetch(`${base}/studio/canvaskit.wasm?version=fixture`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    assert.equal(Number(head.headers.get('content-length')), (await readFile(files.get('studio/canvaskit.wasm'))).byteLength);
    for (const url of [
      '/studio/unknown.ttf',
      '/studio/fonts/%2fInter-Regular.ttf',
      '/studio/%2e%2e%2fpackage.json',
      '/studio/video/templates/agent-relay/poster.png',
      ...retiredBlockIds.map(id => `/studio/video/blocks/${id}/preview.png`),
    ]) {
      assert.equal((await fetch(base + url)).status, 404, url);
    }
    assert.equal((await fetch(`${base}/studio/canvaskit.wasm`, { method: 'POST' })).status, 404);
  } finally {
    await server?.close();
    await rm(temporary, { recursive: true, force: true });
  }
});

test('actual build emits expected Studio assets into the configured temporary output', { timeout: 30_000 }, async () => {
  const temporary = await realpath(await mkdtemp(path.join(tmpdir(), 'studio-browser-build-')));
  try {
    await writeFile(path.join(temporary, 'index.html'), '<!doctype html><title>Studio asset fixture</title>');
    const output = path.join(temporary, 'isolated-output');
    await build({
      configFile: false, root: temporary, publicDir: false,
      plugins: [studioAssets(repository)], logLevel: 'silent',
      build: { outDir: output, emptyOutDir: true },
    });
    for (const [relative, source] of files) {
      assert.equal(digest(await readFile(path.join(output, relative))), digest(await expectedAsset(source)), relative);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
