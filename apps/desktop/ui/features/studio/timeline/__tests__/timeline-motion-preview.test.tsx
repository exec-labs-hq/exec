import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { projectDocFrom } from '@exec-studio/sync';
import { studioAssets } from '../../../../../config/vite/studio.js';
import {
  BoundedMotionHtmlCache,
  fetchMotionBlobHtml,
  MAX_MOTION_BLOB_BYTES,
  studioMotionBlobSource,
} from '../../../../platform/tauri/studio/media-motion.js';
import { buildPlayerSrcdoc } from '../runtime/usePlayerHandle.js';
import { useTimeline } from '../runtime/useTimeline.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_PATH = path.resolve(THIS_DIR, '../runtime/player-frame-bridge.js');
const REPO_ROOT = path.resolve(THIS_DIR, '../../../../../../../');
const PROJECT_ID = 'cp_22222222-2222-2222-2222-222222222222';
const MOTION_HASH = 'b'.repeat(40);

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
});

describe('SL12 motion preview hydration, bounded byte cache, and CSP sandbox execution', () => {
  it('registers /studio/video/exec-kit.iife.js in Vite studioAssets', async () => {
    const plugin = studioAssets(REPO_ROOT);
    expect(plugin.name).toBe('studio-browser-assets');
    const emitted: string[] = [];
    const generate = plugin.generateBundle as unknown as (this: { emitFile: (f: { fileName: string }) => void }) => Promise<void>;
    await generate.call({ emitFile: (f) => emitted.push(f.fileName) });
    expect(emitted).toContain('studio/video/exec-kit.iife.js');
  });

  it('enforces <= 128 KiB on motion .html fetch and tracks exact bytes in BoundedMotionHtmlCache', async () => {
    expect(MAX_MOTION_BLOB_BYTES).toBe(131_072);
    expect(studioMotionBlobSource(PROJECT_ID, MOTION_HASH)).toBe(
      `exec-studio://${PROJECT_ID}/motion/${MOTION_HASH}.html`,
    );
    expect(studioMotionBlobSource('bad_project', MOTION_HASH)).toBeNull();
    expect(studioMotionBlobSource(PROJECT_ID, 'not-a-sha1')).toBeNull();

    const controller = new AbortController();
    const oversizeBytes = new Uint8Array(MAX_MOTION_BLOB_BYTES + 1).fill(0x61);
    await expect(
      fetchMotionBlobHtml(
        { projectId: PROJECT_ID, hash: MOTION_HASH, signal: controller.signal },
        async () =>
          new Response(oversizeBytes, {
            status: 200,
            headers: { 'Content-Length': String(oversizeBytes.byteLength) },
          }),
      ),
    ).rejects.toThrow(/128|size|length/i);

    const cache = new BoundedMotionHtmlCache(64);
    cache.set('k1', '1234567890'); // 10 B
    expect(cache.totalBytes).toBe(10);
    cache.set('k1', '1234'); // overwrite subtracts 10 B, adds 4 B -> 4 B
    expect(cache.totalBytes).toBe(4);
    cache.set('k2', 'x'.repeat(50)); // 54 B <= 64 B
    expect(cache.totalBytes).toBe(54);
    cache.set('k3', 'y'.repeat(20)); // evicts k1 (4 B) + k2 (50 B) -> 20 B
    expect(cache.get('k1')).toBeUndefined();
    expect(cache.get('k3')).toBe('y'.repeat(20));
    expect(cache.totalBytes).toBe(20);
  });

  it('hydrates motion .html blob in useTimeline, serves local ExecKit, runs motion script under script-src self, and blocks sandbox escapes', async () => {
    const fragmentHtml = `<template>
      <style>
        #root { position: absolute; inset: 0; }
        .headline { color: var(--p-accent, #fff); }
      </style>
      <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
        <h1 class="headline" id="headline">Default</h1>
      </div>
      <script>
        const tl = gsap.timeline({ paused: true });
        const copy = ExecKit.param('headline', 'Default');
        const heading = document.querySelector('#m_c_mot--headline') || document.querySelector('#headline');
        if (heading) heading.textContent = copy;
        ExecKit.words(heading, { mode: 'words' }).forEach((span, idx) => {
          tl.from(span, { y: 24, opacity: 0, duration: 0.4 }, idx * 0.08);
        });
        let escapeBlocked = 0;
        try { void window.parent.document; } catch (err) { escapeBlocked = escapeBlocked + 1; }
        try { void window.top.document; } catch (err) { escapeBlocked = escapeBlocked + 1; }
        try { void window.localStorage.length; } catch (err) { escapeBlocked = escapeBlocked + 1; }
        try { void ({}).constructor; } catch (err) { escapeBlocked = escapeBlocked + 1; }
        window.__motionEscapeProbe = { blocked: escapeBlocked, ctorType: typeof ({}).constructor };
        window.__timelines["$ID"] = tl;
      </script>
    </template>`;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === `exec-studio://${PROJECT_ID}/motion/${MOTION_HASH}.html`) {
        const bytes = new TextEncoder().encode(fragmentHtml);
        return new Response(bytes, { status: 200, headers: { 'Content-Length': String(bytes.byteLength) } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const project = projectDocFrom(new Y.Doc());
    project.doc.transact(() => {
      const tlRoot = project.doc.getMap('timeline');
      tlRoot.set('settings', new Y.Map<unknown>([['width', 1920], ['height', 1080], ['fps', 30]]));
      const order = new Y.Array<string>();
      order.insert(0, ['t_m1']);
      tlRoot.set('trackOrder', order);
      const tracks = new Y.Map<Y.Map<unknown>>();
      tracks.set('t_m1', new Y.Map<unknown>([['kind', 'motion'], ['name', 'Motion'], ['muted', false], ['locked', false], ['gainDb', 0]]));
      tlRoot.set('tracks', tracks);
      const clips = new Y.Map<Y.Map<unknown>>();
      clips.set('c_mot', new Y.Map<unknown>([
        ['type', 'motion'],
        ['track', 't_m1'],
        ['start', 0],
        ['dur', 90],
        ['blockId', null],
        ['source', JSON.stringify({ hash: MOTION_HASH, ext: 'html', bytes: fragmentHtml.length })],
        ['revision', 1],
        ['params', JSON.stringify({ headline: 'Ship Fast' })],
        ['paramDefs', JSON.stringify([{ key: 'headline', type: 'text', label: 'Headline', default: 'Default' }])],
        ['assets', '{}'],
        ['scope', 'overlay'],
      ]));
      tlRoot.set('clips', clips);
    });

    let latestHtml: string | null = null;
    function Harness() {
      const state = useTimeline(PROJECT_ID, 'client-1', project);
      latestHtml = state.compiled?.html ?? null;
      return null;
    }

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<Harness />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(latestHtml).not.toBeNull();
    expect(latestHtml!).toContain('/studio/video/exec-kit.iife.js');

    const srcdoc = buildPlayerSrcdoc(latestHtml!, 'tauri://localhost');
    const executableInlineScript = /<script(?![^>]*\bsrc=)(?![^>]*\btype=["']application\/json["'])[^>]*>/i;
    expect(srcdoc).not.toMatch(executableInlineScript);

    const parsedDoc = new DOMParser().parseFromString(srcdoc, 'text/html');
    const recordedTweens: Array<{ method: string; args: unknown[] }> = [];
    const blockedErr = () => { throw new DOMException('Blocked', 'SecurityError'); };
    const sandboxWin: Record<string, unknown> = {
      origin: 'null',
      document: parsedDoc,
      get parent() { return { postMessage: vi.fn(), get document() { return blockedErr(); } }; },
      get top() { return { get document() { return blockedErr(); } }; },
      get localStorage() { return blockedErr(); },
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      ExecKit: {
        param: (key: string, fallback: unknown) => {
          const comp = String(sandboxWin.__execActiveComp ?? '');
          const map = (sandboxWin.__hfVariablesByComp as Record<string, Record<string, unknown>> | undefined)?.[comp];
          return map && Object.hasOwn(map, key) ? map[key] : fallback;
        },
        words: (el: Element | null) => {
          if (!el) return [];
          const parts = (el.textContent ?? '').trim().split(/\s+/).filter(Boolean);
          el.textContent = '';
          return parts.map((word) => {
            const span = parsedDoc.createElement('span');
            span.textContent = word;
            el.appendChild(span);
            return span;
          });
        },
      },
      gsap: {
        timeline: () => ({
          from: (...args: unknown[]) => recordedTweens.push({ method: 'from', args }),
          fromTo: (...args: unknown[]) => recordedTweens.push({ method: 'fromTo', args }),
          to: (...args: unknown[]) => recordedTweens.push({ method: 'to', args }),
          set: (...args: unknown[]) => recordedTweens.push({ method: 'set', args }),
        }),
      },
    };
    const vmPath = path.resolve(THIS_DIR, '../runtime/player-motion-vm.js');
    const vmCode = fs.existsSync(vmPath) ? fs.readFileSync(vmPath, 'utf8') : '';
    vm.runInNewContext(`${vmCode}\n${fs.readFileSync(BRIDGE_PATH, 'utf8')}`, { window: sandboxWin, document: parsedDoc });

    expect((sandboxWin.__timelines as Record<string, unknown>)?.m_c_mot).toBeDefined();
    expect(recordedTweens.filter((t) => t.method === 'from')).toHaveLength(2); // "Ship", "Fast"
    expect(sandboxWin.__motionEscapeProbe).toEqual({ blocked: 3, ctorType: 'undefined' });
  });

  it('concatenates multi-script motion blocks, executes unicode/regex/break/continue/new/destructuring, and records __motionErrors while resetting __execActiveComp', () => {
    const compiledHtml = `<!doctype html><html><head></head><body>
      <div id="m_c_multi"><span id="out"></span></div><div id="m_c_err"></div>
      <script>
        window.__hfVariablesByComp = Object.assign({}, window.__hfVariablesByComp || {}, {"m_c_multi":{"raw":"A\\u003cB\\r\\nskip\\r\\nkeep"},"m_c_err":{"x":1}});
        /*__exec_motion:m_c_multi__*/
        const raw = "A\\u003cB\\r\\nskip\\r\\nkeep";
        const [firstLine, ...restLines] = raw.split(/\\r?\\n/);
        const { a, b: alias = 7 } = { a: 3 };
        window.__partOne = { firstLine, restCount: restLines.length, sum: a + alias };
        /*__exec_motion_end__*/
        /*__exec_motion:m_c_multi__*/
        const seen = new Set(), lookup = new Map([["keep", 42]]), re = new RegExp("^A<B$"), picked = new Array(0);
        for (const ln of raw.split(/\\r?\\n/)) {
          if (ln === "skip") continue;
          seen.add(ln); picked.push(ln);
          if (picked.length >= 2) break;
        }
        let acc = 0;
        for (let i = 0; i < 5; i++) { if (i === 1) continue; if (i === 4) break; acc += i; }
        let w = 0;
        while (w < 5) { w += 1; if (w === 2) continue; if (w === 3) break; }
        let blockedFn = false;
        try { void new Function("return 1"); } catch (e) { blockedFn = true; }
        window.__partTwo = { hasFirst: re.test(window.__partOne.firstLine), kept: lookup.get(picked[1]), seenSize: seen.size, acc, w, blockedFn };
        window.__timelines["m_c_multi"] = gsap.timeline({ paused: true });
        /*__exec_motion_end__*/
        /*__exec_motion:m_c_err__*/
        throw new Error("boom in motion");
        /*__exec_motion_end__*/
      </script></body></html>`;

    const srcdoc = buildPlayerSrcdoc(compiledHtml, 'tauri://localhost');
    expect(srcdoc).toContain('tauri://localhost/studio/video/player-motion-vm.js');
    const parsedDoc = new DOMParser().parseFromString(srcdoc, 'text/html');
    const sandboxWin: Record<string, unknown> = {
      origin: 'null', document: parsedDoc, parent: { postMessage: vi.fn() }, postMessage: vi.fn(), addEventListener: vi.fn(),
      gsap: { timeline: () => ({ fromTo: vi.fn(), to: vi.fn(), set: vi.fn() }) },
    };
    const vmPath = path.resolve(THIS_DIR, '../runtime/player-motion-vm.js');
    const vmCode = fs.existsSync(vmPath) ? fs.readFileSync(vmPath, 'utf8') : '';
    vm.runInNewContext(`${vmCode}\n${fs.readFileSync(BRIDGE_PATH, 'utf8')}`, { window: sandboxWin, document: parsedDoc });

    expect(sandboxWin.__partOne).toEqual({ firstLine: 'A<B', restCount: 2, sum: 10 });
    expect(sandboxWin.__partTwo).toEqual({ hasFirst: true, kept: 42, seenSize: 2, acc: 5, w: 3, blockedFn: true });
    expect(sandboxWin.__execActiveComp).toBeNull();
    expect(sandboxWin.__motionErrors).toEqual([
      expect.objectContaining({ compId: 'm_c_err', message: expect.stringContaining('boom in motion') }),
    ]);
  });
});
