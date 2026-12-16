import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { expect, test, vi } from 'vitest';
import type { Connect } from 'vite';
import { studioAssets } from '../studio.js';
import { guardStudioVideoSandbox } from '../studio-video-sandbox.js';

function vendorFile(name: string): Buffer {
  const fixtureDir = path.dirname(fileURLToPath(import.meta.url));
  return readFileSync(path.resolve(fixtureDir, '../../../../../packages/editor/vendor', name));
}

test('the guarded player skips a DOM probe for opaque frames and keeps the same-origin fast path', () => {
  const asset = guardStudioVideoSandbox('player.js', vendorFile('player.js'));
  const body = /_getSameOriginIframeDocument\(\)\{(.+?)\}_setIframeMediaMuted/.exec(asset.toString())?.[1];
  expect(body).toBeDefined();
  const read = new Script(`(function() { ${body} })`).runInNewContext() as (
    this: { iframe: { hasAttribute: () => boolean; sandbox: { contains: () => boolean }; contentDocument: object } }
  ) => object | null;
  const doc = {};
  const lookup = vi.fn(() => doc);
  const iframe = { hasAttribute: () => true, sandbox: { contains: () => false }, get contentDocument() { return lookup(); } };
  expect(read.call({ iframe })).toBeNull();
  expect(lookup).not.toHaveBeenCalled();
  iframe.sandbox.contains = () => true;
  expect(read.call({ iframe })).toBe(doc);
  expect(lookup).toHaveBeenCalledTimes(1);
});

test('the guarded child keeps its local DOM and skips the frameElement getter only in an opaque origin', () => {
  const asset = guardStudioVideoSandbox('hf-runtime.iife.js', vendorFile('hf-runtime.iife.js'));
  const probe = /function Go\(e\)\{(.+?)\}function _l/.exec(asset.toString())?.[1];
  expect(probe).toBeDefined();
  const lookup = vi.fn(() => ({ hasAttribute: () => true }));
  const read = new Script(`(function(e) { ${probe} })`).runInNewContext({ lt: () => true, iN: 'data-hf-player-frame' }) as (
    doc: { defaultView: { origin: string; frameElement: { hasAttribute: () => boolean } } }
  ) => boolean;
  const defaultView = { origin: 'null', get frameElement() { return lookup(); } };
  expect(read({ defaultView })).toBe(false);
  expect(lookup).not.toHaveBeenCalled();
  defaultView.origin = 'http://127.0.0.1';
  expect(read({ defaultView })).toBe(true);
  expect(lookup).toHaveBeenCalledTimes(1);
});

test('rejects an unknown version shape instead of silently dropping a guard', () => {
  const differentSource = Buffer.from('/* vendor source changed */');
  expect(() => guardStudioVideoSandbox('player.js', differentSource)).toThrow(/pinned video player sandbox guards/);
  expect(guardStudioVideoSandbox('gsap.min.js', differentSource)).toBe(differentSource);
});

test('the dev server serves revisioned preview scripts fresh and keeps artwork cacheable', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../');
  const configure = studioAssets(root).configureServer as (
    server: { middlewares: { use(fn: Connect.NextHandleFunction): void } }
  ) => void;
  let serve: Connect.NextHandleFunction | undefined;
  configure({ middlewares: { use(fn) { serve = fn; } } });
  if (!serve) throw new Error('Missing Studio dev asset middleware');
  const handler = serve;
  const headersFor = (url: string) => new Promise<ReadonlyMap<string, unknown>>((resolve, reject) => {
    const headers = new Map<string, unknown>();
    handler({ method: 'GET', url } as Connect.IncomingMessage, {
      setHeader: (name: string, value: unknown) => headers.set(name, value),
      end: () => resolve(headers),
    } as never, error => reject(error ?? new Error(`Missing asset: ${url}`)));
  });
  const player = await headersFor('/studio/video/player.js?preview=2');
  const vm = await headersFor('/studio/video/player-motion-vm.js?preview=2');
  const font = await headersFor('/studio/fonts/Inter-Regular.ttf');
  expect(player.get('Cache-Control')).toBe('no-store');
  expect(vm.get('Cache-Control')).toBe('no-store');
  expect(font.get('Cache-Control')).toBe('max-age=31536000, immutable');
});
