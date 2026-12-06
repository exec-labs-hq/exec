import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import { expect, test } from "vitest";
import type { Editor } from "@exec-studio/core/editor";

declare global {
  interface Window {
    __execCanvasHarness: { editor: Editor; surface: { requestRender(): void } };
  }
}

type HarnessWindow = Window;

test(
  "real harness follows both Exec themes without changing its document or surface",
  // Hosted macOS runs take 33-39 s here with four workers sharing three cores, so 45 s left no margin.
  { timeout: 120_000 },
  async () => {
    const startedAt = Date.now();
    const evidence = await mkdtemp(join(tmpdir(), "exec-canvas-theme-"));
    const server = await createServer({
      configFile: fileURLToPath(
        new URL("../dev/vite.config.ts", import.meta.url),
      ),
      logLevel: "error",
    });
    let browser;
    try {
      await server.listen();
      browser = await chromium.launch({
        headless: true,
        channel: "chromium",
        args: ["--enable-gpu", "--use-angle=metal"],
      });
      const page = await browser.newPage({
        viewport: { width: 1440, height: 1000 },
        deviceScaleFactor: 1,
      });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto("http://127.0.0.1:5187", { waitUntil: "networkidle" });
      await page.waitForFunction(
        () =>
          (window as HarnessWindow).__execCanvasHarness?.editor.renderer
            ?.fontsLoaded,
      );
      const result = await page.evaluate(async () => {
        const { editor } = (window as HarnessWindow).__execCanvasHarness;
        const renderer = editor.renderer!;
        const graph = editor.graph;
        const first = graph.getChildren(editor.state.currentPageId)[0];
        editor.updateNodeWithUndo(
          first.id,
          { width: first.width + 1 },
          "Theme fixture edit",
        );
        editor.select([first.id]);
        editor.zoomTo100();
        editor.pan(30 - editor.state.panX, 30 - editor.state.panY);
        const document = JSON.stringify([...graph.nodes]);
        const state = editor.state;
        const undo = editor.undo;
        const before = {
          pageColor: { ...state.pageColor },
          selected: [...state.selectedIds],
          panX: state.panX,
          panY: state.panY,
          zoom: state.zoom,
          canUndo: editor.undo.canUndo,
          canRedo: editor.undo.canRedo,
          undoLabel: editor.undo.undoLabel,
          redoLabel: editor.undo.redoLabel,
        };
        const styles = () => {
          const root = getComputedStyle(window.document.documentElement);
          const probe = window.document.createElement("span");
          probe.style.color = "var(--canvas-floor)";
          window.document.body.append(probe);
          const computed = getComputedStyle(probe).color;
          probe.remove();
          const sample = window.document
            .createElement("canvas")
            .getContext("2d")!;
          sample.fillStyle = computed;
          sample.fillRect(0, 0, 1, 1);
          return {
            floorToken: root.getPropertyValue("--canvas-floor").trim(),
            expectedFloor: Array.from(sample.getImageData(0, 0, 1, 1).data),
            radius: getComputedStyle(window.document.querySelector("button")!)
              .borderRadius,
            expectedRadius: root.getPropertyValue("--radius-small").trim(),
          };
        };
        const samples = [];
        for (const theme of ["dark", "light", "dark"]) {
          window.document.documentElement.dataset.theme = theme;
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          samples.push({
            theme,
            floor: [] as number[],
            ruler: [] as number[],
            ...styles(),
          });
        }
        return {
          samples,
          sameEditor:
            editor === (window as HarnessWindow).__execCanvasHarness.editor,
          sameRenderer: renderer === editor.renderer,
          sameGraph: graph === editor.graph,
          sameState: state === editor.state,
          sameUndo: undo === editor.undo,
          sameDocument: document === JSON.stringify([...editor.graph.nodes]),
          before,
          after: {
            pageColor: { ...editor.state.pageColor },
            selected: [...editor.state.selectedIds],
            panX: editor.state.panX,
            panY: editor.state.panY,
            zoom: editor.state.zoom,
            canUndo: editor.undo.canUndo,
            canRedo: editor.undo.canRedo,
            undoLabel: editor.undo.undoLabel,
            redoLabel: editor.undo.redoLabel,
          },
        };
      });
      for (const [index, sample] of result.samples.entries()) {
        await page.evaluate((theme) => {
          window.document.documentElement.dataset.theme = theme;
        }, sample.theme);
        await page.waitForTimeout(100);
        const screenshot = await page.screenshot({
          path: join(
            evidence,
            `${sample.theme}${index === 2 ? "-return" : ""}.png`,
          ),
        });
        const pixels = await page.evaluate(
          (encoded) => {
            const renderer = (window as HarnessWindow).__execCanvasHarness
              .editor.renderer!;
            const image = renderer.ck.MakeImageFromEncoded(
              new Uint8Array(encoded),
            )!;
            const top = window.document
              .querySelector("canvas")!
              .getBoundingClientRect().top;
            const pixel = (x: number, y: number) =>
              Array.from(
                image.readPixels(x, Math.round(top + y), {
                  width: 1,
                  height: 1,
                  colorType: renderer.ck.ColorType.RGBA_8888,
                  alphaType: renderer.ck.AlphaType.Unpremul,
                  colorSpace: renderer.ck.ColorSpace.SRGB,
                })!,
              );
            try {
              return { floor: pixel(35, 45), ruler: pixel(1, 1) };
            } finally {
              image.delete();
            }
          },
          [...screenshot],
        );
        Object.assign(sample, pixels);
        expect.soft(sample.floorToken).not.toBe("");
        expect.soft(sample.floor).toEqual(sample.expectedFloor);
        expect.soft(sample.radius).toBe(sample.expectedRadius);
      }
      expect.soft(result.samples[0].floor).not.toEqual(result.samples[1].floor);
      expect.soft(result.samples[0].ruler).not.toEqual(result.samples[1].ruler);
      expect(result.samples[0].floor).toEqual(result.samples[2].floor);
      expect(result.samples[0].ruler).toEqual(result.samples[2].ruler);
      expect(
        result.sameEditor &&
          result.sameRenderer &&
          result.sameGraph &&
          result.sameDocument &&
          result.sameState &&
          result.sameUndo,
      ).toBe(true);
      expect(result.after).toEqual(result.before);
      expect(errors).toEqual([]);
      await writeFile(
        join(evidence, "report.json"),
        JSON.stringify(result, null, 2) + "\n",
        { flag: "wx" },
      );
      console.error("Canvas theme evidence:", evidence, `body ${Date.now() - startedAt}ms`);
    } finally {
      await browser?.close();
      await server.close();
    }
  },
);
