import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build, preview } from '../../apps/desktop/node_modules/vite/dist/node/index.js';
import originalTransform from '../../apps/desktop/node_modules/vite-plugin-top-level-await/exports/import.mjs';
import { studioLayoutInitialization } from '../../apps/desktop/config/vite/studio-layout.ts';

const repository = fileURLToPath(new URL('../..', import.meta.url));
const requireStudio = createRequire(path.join(repository, 'packages/studio/package.json'));
const { chromium } = requireStudio('playwright');
const baseline = process.env.CANVAS_LAYOUT_PROOF_MODE === 'baseline';

for (const [target, minify] of [['safari13', true], ['chrome105', true], ['safari13', false]]) {
  test(`layout initialization preserves values, order and failures (${target}, minify=${minify})`,
    { timeout: 30_000 }, async () => {
      const root = await realpath(await mkdtemp(path.join(tmpdir(), 'studio-layout-proof-')));
      let server;
      let browser;
      try {
        await writeFile(path.join(root, 'engine.js'),
          'window.order.push("initializing");\nconst decode = parts => parts[0];\nconst value = await Promise.resolve(decode`'
          + String.fromCharCode(0) + '0123456789ABCDEF`);\nwindow.order.push("ready");\nexport { value };\n');
        await writeFile(path.join(root, 'consumer.js'),
          'import {value} from "./engine.js"; window.order.push("consumer"); window.layoutValue=value;\n');
        await writeFile(path.join(root, 'failed-engine.js'),
          'await Promise.reject(new Error("layout fixture refused")); export const value=1;\n');
        await writeFile(path.join(root, 'failed-consumer.js'),
          'import {value} from "./failed-engine.js"; window.failedConsumerRan=value;\n');
        const prelude = '<script>window.order=[];window.failures=[];'
          + 'addEventListener("unhandledrejection",event=>window.failures.push(event.reason.message));</script>';
        await writeFile(path.join(root, 'index.html'),
          '<!doctype html>' + prelude + '<script type="module" src="./consumer.js"></script>');
        await writeFile(path.join(root, 'failure.html'),
          '<!doctype html>' + prelude + '<script type="module" src="./failed-consumer.js"></script>');
        const output = path.join(root, 'output');
        await build({
          configFile: false, root, publicDir: false, logLevel: 'silent',
          plugins: [baseline ? originalTransform() : studioLayoutInitialization(target)],
          build: { target, minify, outDir: output, emptyOutDir: true,
            rollupOptions: { input: [path.join(root, 'index.html'), path.join(root, 'failure.html')] } },
        });
        assert.match(await readFile(path.join(output, 'index.html'), 'utf8'), /type="module"/);
        server = await preview({ configFile: false, root, publicDir: false,
          logLevel: 'silent', build: { outDir: output },
          preview: { host: '127.0.0.1', port: 0, strictPort: true } });
        const address = server.httpServer.address();
        assert.equal(typeof address, 'object');
        browser = await chromium.launch({ headless: true });
        const page = await browser.newPage();
        const base = `http://127.0.0.1:${address.port}`;
        await page.goto(base + '/index.html');
        await page.waitForFunction(() => window.layoutValue !== undefined);
        assert.deepEqual(await page.evaluate(() => window.order), ['initializing', 'ready', 'consumer']);
        assert.equal(await page.evaluate(() => window.layoutValue), String.fromCharCode(0) + '0123456789ABCDEF');
        assert.deepEqual(await page.evaluate(() => window.failures), []);
        await page.goto(base + '/failure.html');
        await page.waitForFunction(() => window.failures.length > 0);
        assert.deepEqual(await page.evaluate(() => window.failures), ['layout fixture refused']);
        assert.equal(await page.evaluate(() => window.failedConsumerRan), undefined);
      } finally {
        await browser?.close();
        await server?.close();
        await rm(root, { recursive: true, force: true });
      }
    });
}

test('module transform preserves a NUL immediately before decimal digits', { timeout: 30_000 }, async () => {
  const plugin = baseline ? originalTransform() : studioLayoutInitialization('safari13');
  const config = { build: { target: 'safari13', minify: 'esbuild', assetsDir: 'assets' } };
  await plugin.config.call({}, config, { command: 'build', mode: 'test' });
  assert.equal(config.build.minify, 'esbuild', 'caller minification setting remains intact');
  const source = 'const value = await Promise.resolve(`'
    + String.fromCharCode(0) + '0123456789ABCDEF`); export { value };';
  const bundle = { 'entry.js': { type: 'chunk', fileName: 'entry.js', code: source } };
  await plugin.generateBundle.call({}, { format: 'es' }, bundle, false);
  const module = await import('data:text/javascript;base64,' + Buffer.from(bundle['entry.js'].code).toString('base64'));
  await module.__tla;
  assert.equal(module.value, String.fromCharCode(0) + '0123456789ABCDEF');
});
