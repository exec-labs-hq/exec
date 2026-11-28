import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PlayerSurface, { resetPlayerScriptLoaderForTests } from '../components/PlayerSurface.js';
import { buildPlayerSrcdoc } from '../runtime/usePlayerHandle.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BRIDGE_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../runtime/player-frame-bridge.js');
const HTML = (name: string) => `<!doctype html><html><body><div class="${name}"></div></body></html>`;
const WARNING = '[data-testid="timeline-player-scene-warning"]';

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  resetPlayerScriptLoaderForTests();
});

function runBridge(renderId: string | undefined, scripts: Record<string, string>) {
  const parsed = new DOMParser().parseFromString(buildPlayerSrcdoc('<body></body>', 'tauri://localhost', renderId), 'text/html');
  parsed.getElementById('exec-timeline-spec')!.textContent = JSON.stringify({ timelines: {}, motionScripts: scripts });
  const bridge = parsed.querySelector('script[src*="player-bridge.js"]');
  Object.defineProperty(parsed, 'currentScript', { value: bridge });
  const postToParent = vi.fn();
  const timeline = { fromTo: vi.fn(), to: vi.fn(), set: vi.fn() };
  const win: Record<string, unknown> = {
    origin: 'null', document: parsed, parent: { postMessage: postToParent }, postMessage: vi.fn(), addEventListener: vi.fn(),
    gsap: { timeline: () => timeline }, __runMotionScript: () => { throw new Error('secret iframe detail'); },
  };
  vm.runInNewContext(fs.readFileSync(BRIDGE_PATH, 'utf8'), { window: win, document: parsed });
  return { postToParent, bridge };
}

describe('player frame bridge failed-scene report', () => {
  it('stamps the render id on the bridge tag only and reports a count without error text', () => {
    const { postToParent, bridge } = runBridge('render-abc-123', { m1: 'x', m2: 'y' });
    expect(bridge?.getAttribute('data-exec-render-id')).toBe('render-abc-123');
    expect(postToParent).toHaveBeenCalledTimes(1);
    const message = postToParent.mock.calls[0]![0];
    expect(message).toEqual({ source: 'exec-motion-status', protocolVersion: 1, renderId: 'render-abc-123', failedScenes: 2 });
    expect(JSON.stringify(message)).not.toContain('secret');
  });

  it('stays silent without a render id or without failures, and rejects malformed ids', () => {
    expect(runBridge(undefined, { m1: 'x' }).postToParent).not.toHaveBeenCalled();
    expect(runBridge('bad id"><x', { m1: 'x' }).postToParent).not.toHaveBeenCalled();
    expect(runBridge('render-abc-123', {}).postToParent).not.toHaveBeenCalled();
  });
});

describe('PlayerSurface failed-scene warning', () => {
  async function mount(html: string) {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const view = (h: string) => (
      <PlayerSurface html={h} planHash="h" playing={false} surfaceVisible frame={0} fps={30} muted
        ensureScriptLoaded={async () => {}} />
    );
    await act(async () => root!.render(view(html)));
    const player = container.querySelector('hyperframes-player') as HTMLElement;
    const frameWindow = {} as Window;
    Object.defineProperty(player, 'iframeElement', { value: { contentWindow: frameWindow } });
    const renderId = () => /data-exec-render-id="([^"]+)"/.exec(player.getAttribute('srcdoc') ?? '')![1]!;
    const send = (data: unknown, source: unknown = frameWindow) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { data, source: source as MessageEventSource }));
    });
    const status = (id: string, failedScenes: unknown = 1) => ({ source: 'exec-motion-status', protocolVersion: 1, renderId: id, failedScenes });
    return { view, player, renderId, send, status };
  }

  it('warns with static guidance for the current render and never shows payload text', async () => {
    const { send, status, renderId } = await mount(HTML('a'));
    expect(container!.querySelector(WARNING)).toBeNull();
    await send({ ...status(renderId()), message: 'secret iframe detail' });
    const warning = container!.querySelector(WARNING)!;
    expect(warning.textContent).toBe('1 scene could not play in preview. Ask the agent to repair the affected motion.');
    expect(warning.textContent).not.toContain('secret');
  });

  it('ignores other windows, stale or unknown render ids, and malformed counts', async () => {
    const { send, status, renderId } = await mount(HTML('a'));
    await send(status(renderId()), {} as Window);
    await send(status('r0-stale-render'));
    await send(status(renderId(), -1));
    await send(status(renderId(), '3'));
    await send({ ...status(renderId()), protocolVersion: 2 });
    await send({ ...status(renderId()), source: 'exec-released' });
    expect(container!.querySelector(WARNING)).toBeNull();
  });

  it('drops the warning when a new render replaces the failed one and ignores the old id afterwards', async () => {
    const { send, status, renderId, view } = await mount(HTML('a'));
    const first = renderId();
    await send(status(first, 2));
    expect(container!.querySelector(WARNING)?.textContent).toContain('2 scenes could not play in preview');
    await act(async () => root!.render(view(HTML('b'))));
    expect(renderId()).not.toBe(first);
    expect(container!.querySelector(WARNING)).toBeNull();
    await send(status(first));
    expect(container!.querySelector(WARNING)).toBeNull();
    await send(status(renderId()));
    expect(container!.querySelector(WARNING)).not.toBeNull();
  });
});
