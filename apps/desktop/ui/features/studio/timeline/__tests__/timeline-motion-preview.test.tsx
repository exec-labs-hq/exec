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
import PlayerSurface from '../components/PlayerSurface.js';
import { buildPlayerSrcdoc, resolvePreviewVendor } from '../runtime/usePlayerHandle.js';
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

  it('uses a fresh cache key for every worker script in the opaque preview', () => {
    const origin = 'tauri://localhost';
    const vendorScripts = (['hf-runtime', 'gsap', 'kit'] as const).map(name => resolvePreviewVendor(origin, name));
    const legacyVmTag = '<script src="tauri://localhost/studio/video/player-motion-vm.js"></script>';
    const priorBridgeTag = '<script src="tauri://localhost/studio/video/player-bridge.js?preview=1"></script>';
    const html = buildPlayerSrcdoc(`<body>${legacyVmTag}${priorBridgeTag}</body>`, origin);
    const frame = new DOMParser().parseFromString(html, 'text/html');
    const helpers = [...frame.querySelectorAll('script[src]')].map(node => node.getAttribute('src'));
    expect(helpers).toHaveLength(2);
    const urls = [...vendorScripts, ...helpers].map(src => new URL(src!));
    expect(urls.map(url => url.pathname)).toEqual([
      '/studio/video/hyperframe.runtime.iife.js', '/studio/video/gsap.min.js', '/studio/video/exec-kit.iife.js',
      '/studio/video/player-motion-vm.js', '/studio/video/player-bridge.js',
    ]);
    expect(urls.map(url => url.search)).toEqual(Array(5).fill('?preview=4'));
  });

  it('preserves literal replacement tokens in imported motion code and parameters', () => {
    const motion = 'const escaped = text.replace(/[.*+?^]/g, "\\$&");';
    const variables = { m_intro: { headline: "$& $$ $` $'" } };
    const compiled = '<body><script>window.__hfVariablesByComp = Object.assign({}, window.__hfVariablesByComp || {}, '
      + JSON.stringify(variables) + ');/*__exec_motion:m_intro__*/' + motion + '/*__exec_motion_end__*/</script></body>';
    const frame = new DOMParser().parseFromString(buildPlayerSrcdoc(compiled, 'tauri://localhost'), 'text/html');
    const spec = JSON.parse(frame.querySelector('#exec-timeline-spec')!.textContent!);
    expect(spec.motionScripts.m_intro).toBe(motion);
    expect(spec.variablesByComp).toEqual(variables);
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

  it('recovers motion source when the native scheme is temporarily at capacity', async () => {
    const controller = new AbortController();
    const html = '<template><div>Assistant Chat</div></template>';
    const load = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(html, { status: 200 }));
    await expect(fetchMotionBlobHtml({
      projectId: PROJECT_ID, hash: MOTION_HASH, signal: controller.signal,
    }, load)).resolves.toBe(html);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not retry a missing file or continue after the editor closes', async () => {
    const controller = new AbortController();
    const load = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 }));
    const request = { projectId: PROJECT_ID, hash: MOTION_HASH, signal: controller.signal };
    await expect(fetchMotionBlobHtml(request, load)).rejects.toThrow('could not be loaded');
    expect(load).toHaveBeenCalledTimes(1);
    load.mockResolvedValue(new Response(null, { status: 503 }));
    const retry = fetchMotionBlobHtml(request, load);
    controller.abort();
    await expect(retry).rejects.toMatchObject({ name: 'AbortError' });
    expect(load).toHaveBeenCalledTimes(2);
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

    let finishFetch!: () => void;
    const fetchGate = new Promise<void>(resolve => { finishFetch = resolve; });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === `exec-studio://${PROJECT_ID}/motion/${MOTION_HASH}.html`) {
        await fetchGate;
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
      return <PlayerSurface html={latestHtml} planHash={state.compiled?.planHash ?? 'empty'}
        preparingPreview={state.preparingPreview} playing frame={0} fps={30} muted />;
    }

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<Harness />);
    });
    expect(container.querySelector('[role=status]')?.textContent).toBe('Preparing preview…');
    await act(async () => { finishFetch(); });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(container.querySelector('[role=status]')).toBeNull();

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
});
