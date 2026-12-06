import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { expect, test } from 'vitest';
import type { Editor } from '@exec-studio/core/editor';

declare global {
  interface Window {
    __execCanvasHarness: { editor: Editor; surface: { requestRender(): void } };
    __execFrameLabelLayout: typeof import('../../core/src/canvas/labels/layout').labelLayout;
  }
}

type HarnessWindow = Window;

test('actual frame title pixels contrast with both CSS floors without changing artwork', { timeout: 120_000 }, async () => {
  const startedAt = Date.now();
  const evidence = await mkdtemp(join(tmpdir(), 'exec-frame-title-contrast-'));
  const server = await createServer({
    configFile: fileURLToPath(new URL('../dev/vite.config.ts', import.meta.url)),
    server: { port: 0, strictPort: false }, logLevel: 'error',
  });
  let browser;
  try {
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === 'string') throw new Error('Canvas fixture has no owned port.');
    browser = await chromium.launch({ headless: true, channel: 'chromium',
      args: ['--enable-gpu', '--use-angle=metal'] });
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => (window as HarnessWindow).__execCanvasHarness?.editor.renderer?.fontsLoaded);
    const layoutURL = '/@fs' + fileURLToPath(new URL('../../core/src/canvas/labels/layout.ts', import.meta.url));
    const themeURL = '/@fs' + fileURLToPath(new URL('../../../../../apps/desktop/ui/features/studio/runtime/presentation-theme.ts', import.meta.url));
    await page.evaluate(`import(${JSON.stringify(layoutURL)}).then(module => {
      window.__execFrameLabelLayout = module.labelLayout;
    })`);
    await page.evaluate(`import(${JSON.stringify(themeURL)}).then(module => {
      const { editor, surface } = window.__execCanvasHarness;
      const ck = editor.renderer.ck;
      const canvas = document.querySelector('#canvas');
      canvas.style.background = 'var(--canvas-floor)';
      const theme = module.createPresentationTheme(() => surface.requestRender(), error => { throw error; });
      surface.mount(canvas, { ck, editor, colorSpace: 'srgb', getPresentationTheme: theme.getPresentationTheme });
      window.addEventListener('pagehide', () => theme.dispose(), { once: true });
    })`);
    await page.waitForFunction(() => (window as HarnessWindow).__execCanvasHarness.editor.renderer?.fontsLoaded);
    const fixture = await page.evaluate(async () => {
      const labelLayout = (window as HarnessWindow).__execFrameLabelLayout;
      const { editor } = (window as HarnessWindow).__execCanvasHarness;
      const page = editor.graph.addPage('Contrast fixture');
      const frame = editor.graph.createNode('FRAME', page.id, {
        name: 'Canvas contrast', x: 180, y: 140, width: 320, height: 200,
      });
      await editor.switchPage(page.id);
      editor.clearSelection();
      editor.zoomTo100();
      editor.pan(-editor.state.panX, -editor.state.panY);
      const layout = labelLayout('frame', frame.width);
      if (!layout) throw new Error('Canvas fixture has no frame label.');
      return {
        bounds: { x: frame.x + layout.bounds.x, y: frame.y + layout.bounds.y,
          width: Math.ceil(layout.bounds.width), height: Math.ceil(layout.bounds.height) },
        document: JSON.stringify([...editor.graph.nodes]),
        history: [editor.undo.canUndo, editor.undo.canRedo, editor.undo.undoLabel, editor.undo.redoLabel],
      };
    });
    const samples = [];
    for (const [index, theme] of ['dark', 'light', 'dark'].entries()) {
      await page.evaluate(async (value) => {
        document.documentElement.dataset.theme = value;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, theme);
      const rect = await page.locator('#canvas').boundingBox();
      if (!rect) throw new Error('Canvas fixture is not visible.');
      const screenshot = await page.screenshot({ path: join(evidence, `${theme}-${index}.png`),
        clip: { x: rect.x, y: rect.y, width: 800, height: 600 } });
      const sample = await page.evaluate(({ encoded, bounds }) => {
        const { editor } = (window as HarnessWindow).__execCanvasHarness;
        const renderer = editor.renderer!;
        const image = renderer.ck.MakeImageFromEncoded(new Uint8Array(encoded));
        if (!image) throw new Error('Canvas fixture screenshot is invalid.');
        const format = { colorType: renderer.ck.ColorType.RGBA_8888,
          alphaType: renderer.ck.AlphaType.Unpremul, colorSpace: renderer.ck.ColorSpace.SRGB };
        try {
          const floor = image.readPixels(100, 100, { ...format, width: 1, height: 1 })!;
          const pixels = image.readPixels(Math.round(bounds.x), Math.round(bounds.y),
            { ...format, width: bounds.width, height: bounds.height })!;
          const luminance = (data: ArrayLike<number>, at: number) =>
            (data[at] + data[at + 1] + data[at + 2]) / 3;
          let min = 255, max = 0;
          for (let at = 0; at < pixels.length; at += 4) {
            const value = luminance(pixels, at);
            min = Math.min(min, value); max = Math.max(max, value);
          }
          return { floor: luminance(floor, 0), min, max, floorAlpha: renderer.pageColor.a,
            document: JSON.stringify([...editor.graph.nodes]),
            history: [editor.undo.canUndo, editor.undo.canRedo, editor.undo.undoLabel, editor.undo.redoLabel] };
        } finally { image.delete(); }
      }, { encoded: [...screenshot], bounds: fixture.bounds });
      samples.push({ theme, floor: sample.floor, min: sample.min, max: sample.max });
      expect.soft(sample.floorAlpha).toBe(0);
      expect.soft(theme === 'dark' ? sample.max - sample.floor : sample.floor - sample.min).toBeGreaterThan(60);
      expect.soft(sample.document).toBe(fixture.document);
      expect.soft(sample.history).toEqual(fixture.history);
    }
    expect.soft(samples[0]).toEqual(samples[2]);
    expect(errors).toEqual([]);
    await writeFile(join(evidence, 'report.json'), JSON.stringify({ samples, errors }, null, 2) + '\n', { flag: 'wx' });
    console.error('Frame title contrast evidence:', evidence, `body ${Date.now() - startedAt}ms`);
  } finally {
    await browser?.close();
    await server.close();
  }
});
