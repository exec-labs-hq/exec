import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { CanvasChrome } from "../components/chrome/CanvasChrome.js";
import { CanvasFileStatus } from "../components/chrome/CanvasFileStatus.js";
import { InspectorPaints } from "../components/panels/InspectorPaints.js";
import type { CanvasChromeProps } from "../model/chrome.js";
import { formatImportToast, formatMegabytes, IMPORT_FAILED, safeFileName } from "../model/import-notice.js";
import { NATIVE_FILE_MAX_BYTES, snapshotMediaRecord } from "../model/media-policy.js";
import { ExportScope, useExportScope } from "../runtime/export-scope.js";
import { createChromeFixture, fakeSession, renderLive, tab, workspace, type ChromeFixture } from "./support/chrome-fixture.js";
import { byLabel, click, createFixture, fill, render, type Fixture } from "./support/inspector-fixture.js";

vi.mock("../../../platform/tauri/events.js", () => ({ on: vi.fn(async () => () => {}) }));
const nativeStatus = vi.hoisted(() => ({ current: { state: "pending" } as unknown }));
vi.mock("../api/files.js", async (original) => ({
  ...(await original<typeof import("../api/files.js")>()),
  fileOperationResult: vi.fn(async () => ({ ...(nativeStatus.current as object) })),
  cancelFileOperation: vi.fn(async () => ({})),
}));
class FakeResize { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal("ResizeObserver", FakeResize);

let chrome: ChromeFixture | undefined;
let inspector: Fixture | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await chrome?.dispose();
  chrome = undefined;
  await inspector?.dispose();
  inspector = undefined;
});

test("formatImportToast formats 100 MB, 64 MP, unsupported format, and strips unsafe file names", () => {
  expect(formatMegabytes(NATIVE_FILE_MAX_BYTES + 40_000)).toBe("100.1 MB");
  expect(formatMegabytes(142 * 1024 * 1024)).toBe("142 MB");

  expect(safeFileName("../secret/IMG_0001.HEIC")).toBeNull();
  expect(safeFileName("/fixture/private-person/IMG_0001.HEIC")).toBeNull();
  expect(safeFileName("..")).toBeNull();
  expect(safeFileName("IMG_0001\n.HEIC")).toBeNull();
  expect(safeFileName("IMG\u202Egpj.exe")).toBeNull();
  expect(safeFileName("IMG_0001.HEIC")).toBe("IMG_0001.HEIC");
  expect(safeFileName("photo..final.png")).toBe("photo..final.png");
  expect(safeFileName("cafe\u0301..v2.heic")).toBe("cafe\u0301..v2.heic");
  const truncated = `${"a".repeat(77)}...`;
  expect(safeFileName(truncated)).toBe(truncated);

  const converted = formatImportToast({
    state: "failed",
    error: {
      code: "converted_too_large",
      message: "raw",
      retryable: false,
      details: { code: "converted_too_large", fileName: "scan-rgba.tiff" },
    },
  }, null);
  expect(converted).toMatchObject({
    badge: "Max 100 MB",
    description: '"scan-rgba.tiff" exceeded the 100 MB Canvas limit after lossless conversion.',
  });

  const icloud = formatImportToast({
    state: "failed",
    error: {
      code: "cloud_not_downloaded",
      message: "raw",
      retryable: false,
      details: { code: "cloud_not_downloaded", fileName: "IMG_0042.HEIC" },
    },
  }, null);
  expect(icloud).toMatchObject({
    title: "Image is still in iCloud",
    badge: "iCloud",
    description: 'Download "IMG_0042.HEIC" in Finder first, then import it again.',
  });

  const dims = formatImportToast({
    state: "failed",
    error: {
      code: "dimensions_too_large",
      message: "raw native text",
      retryable: false,
      details: { code: "dimensions_too_large", fileName: "panorama.tif", width: 12000, height: 6000 },
    },
  }, null);
  expect(dims).toMatchObject({
    tone: "error",
    title: "Image resolution is too large",
    badge: "Max 64 MP",
    description: '"panorama.tif" (12,000 x 6,000 px) exceeds the 64 MP limit (up to 16,384 px per side).',
  });
  expect(dims?.description).not.toContain("raw native text");

  const unsupported = formatImportToast({
    state: "failed",
    error: {
      code: "unsupported_format",
      message: "/private/var/raw.pdf",
      retryable: false,
      details: { code: "unsupported_format", fileName: "deck.pdf" },
    },
  }, null);
  expect(unsupported).toMatchObject({
    title: "Unsupported image format",
    badge: "Formats",
    description: '"deck.pdf" isn\'t supported. Choose PNG, JPG, WEBP, GIF, HEIC, AVIF, TIFF, or BMP.',
  });

  const traversal = formatImportToast({
    state: "failed",
    error: {
      code: "file_too_large",
      message: "/fixture/private-person/secret",
      retryable: false,
      details: { code: "file_too_large", fileName: "../secret.png", bytes: 110 * 1024 * 1024 },
    },
  }, null);
  expect(traversal?.description).toBe("This image is 110 MB, which exceeds the 100 MB maximum limit.");
  expect(formatImportToast(null, 1)?.description).toBe(IMPORT_FAILED);
});

test("CanvasImportToast auto-dismisses, pauses while hovered, and projects into Toast even when chrome is hidden", async () => {
  vi.useFakeTimers();
  chrome = createChromeFixture();
  const onDismiss = vi.fn();
  const toast = {
    id: "t1",
    tone: "error" as const,
    title: "Can't import image",
    badge: "Max 100 MB",
    description: '"hero-shot.heic" is 128 MB, which exceeds the 100 MB maximum limit.',
  };

  const current = { session: fakeSession().session };
  const Provider = workspace(current, {});
  const props: CanvasChromeProps = {
    tab, view: chrome.view, input: null, bottomInset: 0, hidden: true,
    showRulers: false, presetsOpen: false, contextMenu: null, onDismissContextMenu: () => {},
    panels: { left: false, inspector: false, focus: "inspector" },
    onTogglePanel: () => {}, onToggleChrome: () => {}, onToggleRulers: () => {},
    onOpenPresets: () => {}, onDismissPresets: () => {}, onCreatePreset: () => {},
    onImport: async () => {}, onCopySelection: async () => {}, onPasteAt: async () => {},
    importToast: toast, onDismissImportToast: onDismiss,
    onSettle: async () => {}, onClose: () => {}, onObstaclesChange: () => {},
  };
  await renderLive(chrome, <Provider><CanvasChrome {...props} /></Provider>);

  expect(chrome.container.querySelector('[role="alert"]')).toBeNull();
  const alert = document.body.querySelector<HTMLElement>('[role="alert"]')!;
  expect(alert).not.toBeNull();
  expect(alert.textContent).toContain("Max 100 MB");
  expect(alert.textContent).toContain('"hero-shot.heic" is 128 MB');

  await act(async () => { alert.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
  await act(async () => { vi.advanceTimersByTime(10_000); });
  expect(onDismiss).not.toHaveBeenCalled();

  await act(async () => { alert.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })); });
  await act(async () => { vi.advanceTimersByTime(8_000); });
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

test("CanvasTitle Import image and CanvasContextMenu Import image here invoke native import entry points", async () => {
  chrome = createChromeFixture();
  const onImport = vi.fn(async () => {});
  const onImportAt = vi.fn(async () => {});
  const current = { session: fakeSession().session };
  const Provider = workspace(current, {});
  await renderLive(chrome, (
    <Provider>
      <CanvasChrome
        tab={tab} view={chrome.view} input={null} bottomInset={0} hidden={false}
        showRulers={false} presetsOpen={false}
        contextMenu={{ nativeEvent: { clientX: 30, clientY: 40 }, documentPoint: { x: 88, y: 144 }, screenPoint: { x: 30, y: 40 } } as never}
        onDismissContextMenu={() => {}} panels={{ left: false, inspector: false, focus: "inspector" }}
        onTogglePanel={() => {}} onToggleChrome={() => {}} onToggleRulers={() => {}}
        onOpenPresets={() => {}} onDismissPresets={() => {}} onCreatePreset={() => {}}
        onImport={onImport} onImportAt={onImportAt}
        onCopySelection={async () => {}} onPasteAt={async () => {}}
        onSettle={async () => {}} onClose={() => {}} onObstaclesChange={() => {}}
      />
    </Provider>
  ));

  // Context menu "Import image here" passes exact scene documentPoint
  const contextRow = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((r) =>
    (r.textContent ?? "").startsWith("Import image here"),
  )!;
  expect(contextRow).toBeDefined();
  await act(async () => contextRow.click());
  expect(onImportAt).toHaveBeenCalledExactlyOnceWith({ x: 88, y: 144 });

  // Title menu "Import image" invokes dialog import
  await act(async () => chrome!.container.querySelector<HTMLButtonElement>('button[aria-label="Canvas actions"]')!.click());
  const titleRow = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (r) => r.textContent === "Import image",
  )!;
  expect(titleRow).toBeDefined();
  await act(async () => titleRow.click());
  expect(onImport).toHaveBeenCalledOnce();
});

test("InspectorPaints Add image fill targets single fillable layers and hides on TEXT or multi-select", async () => {
  inspector = createFixture();
  const onAddImageFill = vi.fn(async () => {});
  const rect = inspector.editor.graph.createNode("RECTANGLE", inspector.editor.state.currentPageId, {
    fills: [fill(0.2, 0.4, 0.6)],
  } as never);
  const textNode = inspector.editor.graph.createNode("TEXT", inspector.editor.state.currentPageId, {
    text: "Hello",
  } as never);

  inspector.editor.select([rect.id]);
  await render(inspector, <InspectorPaints editor={inspector.editor} getCanEdit={() => true} field="fills" onAddImageFill={onAddImageFill} />);
  await click(byLabel(inspector, "Add image fill"));
  expect(onAddImageFill).toHaveBeenCalledExactlyOnceWith(rect.id);

  // Stroke section never offers Add image fill
  await render(inspector, <InspectorPaints editor={inspector.editor} getCanEdit={() => true} field="strokes" onAddImageFill={onAddImageFill} />);
  expect(inspector.container.querySelector('[aria-label="Add image fill"]')).toBeNull();

  // TEXT and LINE nodes do not offer Add image fill
  inspector.editor.select([textNode.id]);
  await render(inspector, <InspectorPaints editor={inspector.editor} getCanEdit={() => true} field="fills" onAddImageFill={onAddImageFill} />);
  expect(inspector.container.querySelector('[aria-label="Add image fill"]')).toBeNull();

  const lineNode = inspector.editor.graph.createNode("LINE", inspector.editor.state.currentPageId, { width: 100, height: 0 } as never);
  inspector.editor.select([lineNode.id]);
  await render(inspector, <InspectorPaints editor={inspector.editor} getCanEdit={() => true} field="fills" onAddImageFill={onAddImageFill} />);
  expect(inspector.container.querySelector('[aria-label="Add image fill"]')).toBeNull();

  // Locked ancestor frame disables Add image fill
  const lockedFrame = inspector.editor.graph.createNode("FRAME", inspector.editor.state.currentPageId, { locked: true } as never);
  const childRect = inspector.editor.graph.createNode("RECTANGLE", lockedFrame.id, { fills: [fill(0.1, 0.2, 0.3)] } as never);
  inspector.editor.select([childRect.id]);
  await render(inspector, <InspectorPaints editor={inspector.editor} getCanEdit={() => true} field="fills" onAddImageFill={onAddImageFill} />);
  expect(inspector.container.querySelector<HTMLButtonElement>('[aria-label="Add image fill"]')?.disabled).toBe(true);
});

test("CanvasFileStatus renders structured 100 MB toast when Replace image fails with file_too_large", async () => {
  chrome = createChromeFixture();
  nativeStatus.current = {
    state: "failed",
    error: {
      code: "file_too_large",
      message: "/fixture/private-person/raw.png",
      retryable: false,
      details: { code: "file_too_large", fileName: "replacement.png", bytes: 135 * 1024 * 1024 },
    },
  };
  function ReplaceStarter() {
    const scope = useExportScope()!;
    return (
      <button type="button" onClick={() => void scope.start("replace_image", async () => ({ state: "pending", operationToken: "op-r" })).catch(() => undefined)}>
        replace
      </button>
    );
  }
  await renderLive(chrome, (
    <ExportScope projectId="status-replace">
      <ReplaceStarter />
      <CanvasFileStatus />
    </ExportScope>
  ));
  await act(async () => chrome!.container.querySelector<HTMLButtonElement>("button")!.click());
  expect(chrome.container.querySelector('[role="alert"]')).toBeNull();
  const alert = document.body.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("Can't replace image");
  expect(alert.textContent).toContain("Max 100 MB");
  expect(alert.textContent).toContain('"replacement.png" is 135 MB');
  expect(alert.textContent).not.toContain("/fixture/private-person");
});

test("snapshotMediaRecord admits up to 100 MiB and 64 MP and rejects beyond either ceiling", () => {
  const hash = "a".repeat(40);
  const makeEntry = (bytes: number, width: number, height: number) => {
    const doc = new Y.Doc();
    const map = doc.getMap<unknown>("media");
    map.set("hash", hash);
    map.set("ext", "png");
    map.set("mime", "image/png");
    map.set("source", "imported");
    map.set("bytes", bytes);
    map.set("width", width);
    map.set("height", height);
    return map;
  };
  expect(snapshotMediaRecord(hash, makeEntry(NATIVE_FILE_MAX_BYTES, 8000, 8000))).toMatchObject({
    hash, bytes: NATIVE_FILE_MAX_BYTES, width: 8000, height: 8000,
  });
  expect(snapshotMediaRecord(hash, makeEntry(NATIVE_FILE_MAX_BYTES + 1, 100, 100))).toBeUndefined();
  expect(snapshotMediaRecord(hash, makeEntry(1024, 8001, 8000))).toBeUndefined();
});
