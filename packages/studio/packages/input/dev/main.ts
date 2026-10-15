import "../../../../../apps/desktop/ui/styles/index.css";
import "./harness.css";
import { getCanvasKit } from "@exec-studio/core/canvaskit";
import { createEditor, type Tool } from "@exec-studio/core/editor";
import { createCanvasInput, createCanvasSurface } from "../src/index";
import wasmURL from "../../../node_modules/canvaskit-wasm/bin/canvaskit.wasm?url";
import { createHarnessTheme } from "./theme";

const canvas = document.querySelector<HTMLCanvasElement>("#canvas")!;
const status = document.querySelector<HTMLOutputElement>("#status")!;
const editor = createEditor({
  getViewportSize: () => ({
    width: canvas.clientWidth,
    height: canvas.clientHeight,
  }),
});
const page = editor.state.currentPageId;
editor.graph.applyImportedStateDuring(() => {
  for (let index = 0; index < 2000; index++) {
    editor.graph.createNode("RECTANGLE", page, {
      name: `Fixture ${index + 1}`,
      x: 70 + (index % 50) * 64,
      y: 70 + Math.floor(index / 50) * 64,
      width: 48,
      height: 48,
      fills: [
        {
          type: "SOLID",
          color: { r: 0.45, g: 0.5, b: 0.9, a: 1 },
          opacity: 1,
          visible: true,
        },
      ],
    });
  }
});
const ck = await getCanvasKit({ locateFile: () => wasmURL });
const surface = createCanvasSurface();
const theme = createHarnessTheme(() => surface.requestRender());
surface.mount(canvas, {
  ck,
  editor,
  colorSpace: "srgb",
  getPresentationTheme: theme.getPresentationTheme,
});
editor.zoomToFit();
const input = createCanvasInput(editor, {});
input.attach(canvas);
input.onCursorChange((cursor) => {
  canvas.style.cursor = cursor;
});
const buttons = [
  ...document.querySelectorAll<HTMLButtonElement>("[data-tool]"),
];
function setTool(tool: Tool) {
  editor.setTool(tool);
  refreshTools(tool);
}
function refreshTools(tool: Tool) {
  for (const button of buttons)
    button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
}
const stopToolRefresh = editor.onEditorEvent("tool:changed", refreshTools);
for (const button of buttons)
  button.addEventListener("click", () => setTool(button.dataset.tool as Tool));
const shortcuts: Record<string, Tool> = {
  KeyV: "SELECT",
  KeyH: "HAND",
  KeyF: "FRAME",
  KeyR: "RECTANGLE",
  KeyT: "TEXT",
  KeyP: "PEN",
};
let previousTool: Tool | null = null;
window.addEventListener("keydown", (event) => {
  if (editor.state.editingTextId || event.target instanceof HTMLInputElement)
    return;
  if (event.code === "Space" && !event.repeat && !editor.state.transforming) {
    previousTool = editor.state.activeTool;
    setTool("HAND");
    event.preventDefault();
  } else if (shortcuts[event.code] && !event.metaKey && !event.ctrlKey)
    setTool(shortcuts[event.code]);
});
window.addEventListener("keyup", (event) => {
  if (event.code === "Space" && previousTool) {
    setTool(previousTool);
    previousTool = null;
  }
});
setTool("SELECT");
status.value = "2,000 nodes ready. Drag selection handles to resize or rotate.";
const renderedDurations: number[] = [];
const renderer = editor.renderer!;
const render = renderer.renderFromEditorState.bind(renderer);
renderer.renderFromEditorState = (...args: Parameters<typeof render>) => {
  const started = performance.now();
  try {
    return render(...args);
  } finally {
    renderedDurations.push(performance.now() - started);
    if (renderedDurations.length > 600) renderedDurations.shift();
  }
};
let benchmarkFrame = 0;
async function benchmark() {
  if (benchmarkFrame) return;
  renderedDurations.length = 0;
  const started = performance.now();
  let frames = 0;
  await new Promise<void>((resolve) => {
    function step(now: number) {
      editor.pan(Math.sin(frames / 20) * 2, 0);
      frames++;
      if (now - started >= 5000) {
        benchmarkFrame = 0;
        resolve();
      } else benchmarkFrame = requestAnimationFrame(step);
    }
    benchmarkFrame = requestAnimationFrame(step);
  });
  const elapsed = performance.now() - started;
  const sorted = [...renderedDurations].sort((a, b) => a - b);
  const result = {
    nodes: 2000,
    frames: renderedDurations.length,
    seconds: elapsed / 1000,
    fps: (renderedDurations.length * 1000) / elapsed,
    p95RenderMs: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
  };
  status.value = `${result.fps.toFixed(1)} fps; p95 render ${result.p95RenderMs.toFixed(1)} ms`;
  return result;
}
document.querySelector("#benchmark")!.addEventListener("click", () => {
  void benchmark();
});
Object.assign(window, {
  __execCanvasHarness: { editor, input, surface, benchmark },
});
window.addEventListener(
  "pagehide",
  () => {
    if (benchmarkFrame) cancelAnimationFrame(benchmarkFrame);
    stopToolRefresh();
    theme.dispose();
    input.detach();
    surface.unmount();
    editor.dispose();
  },
  { once: true },
);
