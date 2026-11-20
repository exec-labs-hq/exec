import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTimelinePlan } from 'exec-video/model';
import { compile } from 'exec-video/compile';
import PlayerSurface, { resetPlayerScriptLoaderForTests } from '../components/PlayerSurface.js';
import { buildPlayerSrcdoc, probeSandboxIsolation } from '../runtime/usePlayerHandle.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_PATH = path.resolve(THIS_DIR, '../runtime/player-frame-bridge.js');
const VIDEO_HASH = 'a'.repeat(40);
const PROJECT_ID = 'cp_11111111-1111-1111-1111-111111111111';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  resetPlayerScriptLoaderForTests();
  vi.restoreAllMocks();
});

describe('PlayerSurface sandbox and CSP security', () => {
  it('mounts <hyperframes-player sandbox-origin> with <iframe sandbox="allow-scripts"> and never allow-same-origin', async () => {
    if (!customElements.get('hyperframes-player')) {
      class FakeHyperframesPlayer extends HTMLElement {
        readonly iframe = document.createElement('iframe');
        constructor() {
          super();
          this.iframe.sandbox.add('allow-scripts', 'allow-same-origin');
        }
        connectedCallback() {
          if (this.hasAttribute('sandbox-origin')) {
            this.iframe.sandbox.remove('allow-same-origin');
          }
          if (!this.iframe.parentElement) this.appendChild(this.iframe);
        }
        get iframeElement() {
          return this.iframe;
        }
      }
      customElements.define('hyperframes-player', FakeHyperframesPlayer);
    }

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        <PlayerSurface
          html="<!doctype html><html><head></head><body></body></html>"
          planHash="hash-1"
          playing={false}
          frame={0}
          fps={30}
          muted={true}
          ensureScriptLoaded={async () => {}}
        />,
      );
    });

    const el = container.querySelector('hyperframes-player') as HTMLElement & {
      iframeElement?: HTMLIFrameElement;
    };
    expect(el).not.toBeNull();
    expect(el.hasAttribute('sandbox-origin')).toBe(true);
    expect(el.hasAttribute('controls')).toBe(false);
    const iframe = el.iframeElement ?? el.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe!.sandbox.contains('allow-scripts')).toBe(true);
    expect(iframe!.sandbox.contains('allow-same-origin')).toBe(false);
  });

  it('emits compiled preview HTML with strict CSP meta, local vendor URLs, and zero CDN references', () => {
    const plan = buildTimelinePlan(
      {
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [{ id: 't_v1', kind: 'video', name: 'Video 1', order: 0, muted: false, locked: false, gainDb: 0 }],
        clips: [
          {
            id: 'c_1',
            type: 'media',
            mediaKind: 'video',
            track: 't_v1',
            start: 0,
            dur: 90,
            src: { hash: VIDEO_HASH, ext: 'mp4', durationMs: 3000, w: 1920, h: 1080, hasAudio: true },
            inMs: 0,
            speed: 1,
            gain: 1,
            fadeInF: 0,
            fadeOutF: 0,
            fit: 'cover',
            muteSource: false,
          },
        ],
      },
      {
        media: {
          [VIDEO_HASH]: { ext: 'mp4', durationMs: 3000, w: 1920, h: 1080, hasAudio: true, proxyReady: false },
        },
      },
    );

    const origin = 'http://127.0.0.1:5173';
    const compiled = compile(plan, {
      mode: 'preview',
      target: 'player',
      resolveMedia: (source) =>
        `exec-studio://${PROJECT_ID}/${source.hash}.${source.ext}?lease=${'e'.repeat(64)}`,
      resolveVendor: (name) => {
        if (name === 'hf-runtime') return `${origin}/studio/video/hyperframe.runtime.iife.js`;
        if (name === 'gsap') return `${origin}/studio/video/gsap.min.js`;
        return '';
      },
    });

    const srcdoc = buildPlayerSrcdoc(compiled.html, origin);
    expect(srcdoc).toMatch(/<meta[^>]+http-equiv=["']Content-Security-Policy["']/i);
    expect(srcdoc).toMatch(/connect-src\s+'none'/i);
    expect(srcdoc).toMatch(/object-src\s+'none'/i);
    expect(srcdoc).toMatch(/exec-studio:/);
    expect(srcdoc).toContain(`${origin}/studio/video/hyperframe.runtime.iife.js`);
    expect(srcdoc).toContain(`${origin}/studio/video/gsap.min.js`);
    expect(srcdoc).toContain(`${origin}/studio/video/player-bridge.js`);
    expect(srcdoc).not.toMatch(/https?:\/\/(cdn\.|unpkg\.|jsdelivr)/i);
  });

  it('blocks parent, top, localStorage, and fetch inside the opaque-origin sandbox probe', async () => {
    expect(fs.existsSync(BRIDGE_PATH)).toBe(true);
    const report = await probeSandboxIsolation({
      getParentDoc: () => {
        throw new DOMException('Blocked a frame with origin "null" from accessing a cross-origin frame.', 'SecurityError');
      },
      getTopDoc: () => {
        throw new DOMException('Blocked a frame with origin "null" from accessing a cross-origin frame.', 'SecurityError');
      },
      getLocalStorage: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
      fetchUrl: async () => {
        throw new TypeError('Refused to connect because it violates the document Content Security Policy.');
      },
    });
    expect(report).toEqual({
      parentBlocked: true,
      topBlocked: true,
      storageBlocked: true,
      fetchBlocked: true,
    });

    const bridgeCode = fs.readFileSync(BRIDGE_PATH, 'utf8');
    expect(bridgeCode).toContain('set-web-audio-media-disabled');
    expect(bridgeCode).toContain('disabled = true');
  });

  it('strips executable inline <script> tags for Tauri release CSP and replays stillMotion + dissolve tweens via #exec-timeline-spec', () => {
    const imgHash = '2'.repeat(40);
    const motHash = '3'.repeat(40);
    const plan = buildTimelinePlan(
      {
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [
          { id: 't_v1', kind: 'video', name: 'Video 1', order: 0, muted: false, locked: false, gainDb: 0 },
          { id: 't_m1', kind: 'motion', name: 'Motion 1', order: 1, muted: false, locked: false, gainDb: 0 },
        ],
        clips: [
          {
            id: 'c_img',
            type: 'media',
            mediaKind: 'image',
            track: 't_v1',
            start: 0,
            dur: 60,
            src: { hash: imgHash, ext: 'png', w: 1920, h: 1080 },
            inMs: 0,
            speed: 1,
            gain: 1,
            fadeInF: 0,
            fadeOutF: 0,
            fit: 'cover',
            muteSource: true,
            stillMotion: 'zoom-in',
          },
          {
            id: 'c_vid',
            type: 'media',
            mediaKind: 'video',
            track: 't_v1',
            start: 48,
            dur: 60,
            src: { hash: VIDEO_HASH, ext: 'mp4', durationMs: 3000, w: 1920, h: 1080 },
            inMs: 0,
            speed: 1,
            gain: 1,
            fadeInF: 0,
            fadeOutF: 0,
            fit: 'cover',
            muteSource: true,
            transition: { kind: 'dissolve', frames: 12 },
          },
          {
            id: 'c_mot',
            type: 'motion',
            track: 't_m1',
            start: 0,
            dur: 60,
            blockId: 'title-kinetic',
            source: { hash: motHash, ext: 'html' },
            revision: 1,
            params: { title: 'Launch' },
            paramDefs: [{ key: 'title', type: 'text', label: 'Title', default: 'Launch' }],
            assets: {},
            scope: 'overlay',
          },
        ],
      },
      {
        media: {
          [imgHash]: { ext: 'png', w: 1920, h: 1080, proxyReady: false },
          [VIDEO_HASH]: { ext: 'mp4', durationMs: 3000, w: 1920, h: 1080, proxyReady: false },
        },
      },
    );

    const origin = 'tauri://localhost';
    const compiled = compile(plan, {
      mode: 'preview',
      target: 'player',
      resolveMedia: (source) => `exec-studio://${PROJECT_ID}/${source.hash}.${source.ext}?lease=${'c'.repeat(64)}`,
      resolveVendor: (name) =>
        name === 'hf-runtime'
          ? `${origin}/studio/video/hyperframe.runtime.iife.js`
          : name === 'gsap'
            ? `${origin}/studio/video/gsap.min.js`
            : '',
    });

    const srcdoc = buildPlayerSrcdoc(compiled.html, origin);
    const executableInlineScript = /<script(?![^>]*\bsrc=)(?![^>]*\btype=["']application\/json["'])[^>]*>/i;
    expect(srcdoc).not.toMatch(executableInlineScript);
    expect(srcdoc).toContain('id="exec-timeline-spec"');

    const parsedDoc = new DOMParser().parseFromString(srcdoc, 'text/html');
    const recordedCalls: Array<{ method: string; args: unknown[] }> = [];
    const sandboxWin: Record<string, unknown> = {
      origin: 'null',
      document: parsedDoc,
      parent: { postMessage: vi.fn() },
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      gsap: {
        timeline: () => ({
          fromTo: (...args: unknown[]) => recordedCalls.push({ method: 'fromTo', args }),
          to: (...args: unknown[]) => recordedCalls.push({ method: 'to', args }),
          set: (...args: unknown[]) => recordedCalls.push({ method: 'set', args }),
        }),
      },
    };
    const bridgeCode = fs.readFileSync(BRIDGE_PATH, 'utf8');
    vm.runInNewContext(bridgeCode, { window: sandboxWin, document: parsedDoc });

    expect(sandboxWin.__hfVariablesByComp).toEqual({ m_c_mot: { title: 'Launch' } });
    expect((sandboxWin.__timelines as Record<string, unknown>)?.main).toBeDefined();
    expect((sandboxWin.__timelines as Record<string, unknown>)?.m_c_mot).toBeDefined();
    expect(recordedCalls.some((c) => c.method === 'fromTo' && c.args[0] === '#c_c_img')).toBe(true);
    expect(recordedCalls.some((c) => c.method === 'fromTo' && c.args[0] === '#w_c_vid')).toBe(true);
  });
});
