import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { build } from '../../apps/desktop/node_modules/vite/dist/node/index.js';
import { studioLayoutInitialization } from '../../apps/desktop/config/vite/studio-layout.ts';

const requireVite = createRequire(new URL('../../apps/desktop/node_modules/vite/package.json', import.meta.url));
const { TraceMap, originalPositionFor } = requireVite('@jridgewell/trace-mapping');

for (const [asynchronous, mode] of [false, true].flatMap(flag =>
  [true, 'hidden', 'inline'].map(mode => [flag, mode]))) {
  test(`debug source locations survive Canvas module lowering (await=${asynchronous}, map=${mode})`, async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'studio-layout-maps-')));
    try {
      const marker = 'canvas-source-map-fixture';
      const source = (asynchronous ? 'await Promise.resolve();' : 'const control = 1;')
        + '\nwindow.canvasMapFixture = () => {\n  throw new Error("' + marker + '");\n};\n';
      await writeFile(path.join(root, 'entry.js'), source);
      const output = await build({ configFile: false, root, publicDir: false, logLevel: 'silent',
        plugins: [studioLayoutInitialization('safari13')],
        build: { target: 'safari13', minify: false, sourcemap: mode, outDir: path.join(root, 'output'),
          rollupOptions: { input: path.join(root, 'entry.js'), output: { entryFileNames: 'entry.js' } } },
      });
      assert.ok(!Array.isArray(output));
      const chunk = output.output.find(item => item.type === 'chunk' && item.isEntry);
      assert.ok(chunk?.map, 'debug build must retain the owning source map');
      const index = chunk.code.indexOf(marker);
      assert.ok(index >= 0, 'actual lowered chunk retains the source marker');
      const before = chunk.code.slice(0, index);
      const line = before.split('\n').length;
      const column = index - before.lastIndexOf('\n') - 1;
      const original = originalPositionFor(new TraceMap(chunk.map), { line, column });
      assert.ok(original.source?.endsWith('entry.js'), 'location resolves to the original source');
      assert.equal(original.line, 3);
      assert.equal(original.column, source.split('\n')[2].indexOf('"' + marker));
      assert.ok(chunk.map.sourcesContent?.includes(source), 'original source content remains available');
      const emitted = await readFile(path.join(root, 'output/entry.js'), 'utf8');
      let emittedMap;
      if (mode === 'inline') {
        const encoded = emitted.match(/sourceMappingURL=data:application\/json;charset=utf-8;base64,([^\s]+)/);
        assert.ok(encoded, 'inline map is emitted on the actual JavaScript');
        emittedMap = JSON.parse(Buffer.from(encoded[1], 'base64').toString('utf8'));
      } else {
        if (mode === 'hidden') assert.equal(emitted.includes('sourceMappingURL='), false);
        else assert.match(emitted, /sourceMappingURL=entry\.js\.map/);
        emittedMap = JSON.parse(await readFile(path.join(root, 'output/entry.js.map'), 'utf8'));
      }
      assert.deepEqual(originalPositionFor(new TraceMap(emittedMap), { line, column }), original);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
