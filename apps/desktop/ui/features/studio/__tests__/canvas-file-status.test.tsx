import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { CanvasFileStatus } from "../components/chrome/CanvasFileStatus.js";
import { ExportScope, useExportScope } from "../runtime/export-scope.js";
import { createChromeFixture, renderLive, type ChromeFixture } from "./support/chrome-fixture.js";

const native = vi.hoisted(() => ({ status: { state: "pending" } as unknown }));
vi.mock("../api/files.js", () => ({
  // A fresh object per query, as the native reply is.
  fileOperationResult: vi.fn(async () => ({ ...(native.status as object) })),
  cancelFileOperation: vi.fn(async () => ({})),
}));
vi.mock("../../../platform/tauri/events.js", () => ({ on: vi.fn(async () => () => {}) }));

let fixture: ChromeFixture;
afterEach(async () => fixture?.dispose());

const failed = { state: "failed" as const, error: { code: "x", message: "raw host text", retryable: true } };
const done = { state: "completed" as const, result: { kind: "export_fig" as const, savedPathLabel: "a.fig" } };

/** Starts one file action whose native result is already terminal, as a closed menu would. */
function Starter({ action }: { action: "import_fig" | "export_fig" }) {
  const scope = useExportScope()!;
  return (
    <button type="button" onClick={() => void scope.start(action, async () => ({ state: "pending", operationToken: "op" })).catch(() => undefined)}>
      go
    </button>
  );
}
async function run(action: "import_fig" | "export_fig", result: typeof failed | typeof done) {
  fixture = createChromeFixture();
  native.status = result;
  await renderLive(fixture, (
    <ExportScope projectId="status-project">
      <Starter action={action} />
      <CanvasFileStatus />
    </ExportScope>
  ));
  await act(async () => fixture.container.querySelector<HTMLButtonElement>("button")!.click());
}

test("a failed import reports fixed copy, never the raw failure", async () => {
  await run("import_fig", { ...failed });
  expect(fixture.container.querySelector('[role="alert"]')).toBeNull();
  const alert = document.body.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("This Figma file could not be added. Try again.");
  expect(document.body.textContent).not.toContain("raw host text");
});

test("a failed export reports its own copy", async () => {
  await run("export_fig", { ...failed });
  expect(fixture.container.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')!.textContent).toContain("This Figma file could not be exported. Try again.");
});

test("a completed file action shows nothing", async () => {
  await run("export_fig", { ...done });
  expect(document.body.querySelector('[role="alert"]')).toBeNull();
});

test("Dismiss hides a failure until the next action", async () => {
  await run("import_fig", { ...failed });
  await act(async () => document.body.querySelector<HTMLButtonElement>('button[aria-label^="Dismiss"]')!.click());
  expect(document.body.querySelector('[role="alert"]')).toBeNull();
  await act(async () => fixture.container.querySelector<HTMLButtonElement>("button")!.click());
  expect(document.body.querySelector('[role="alert"]')).not.toBeNull();
});
