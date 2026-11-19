import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { StudioWorkspaceProvider } from "../components/StudioWorkspaceProvider.js";
import "./support/warm-session-replica.js";

const mocks = vi.hoisted(() => ({
  owners: [] as Array<{ dispose: ReturnType<typeof vi.fn> }>,
  createSession: null as null | ((tab: unknown, change: unknown) => unknown),
  session: vi.fn(() => ({})),
  snapshot: { recovery: [] },
}));
vi.mock("../runtime/media-hydration.js", () => ({
  createMediaHydration: () => {
    const owner = { attach: vi.fn(), dispose: vi.fn(async () => undefined) };
    mocks.owners.push(owner);
    return owner;
  },
}));
vi.mock("../runtime/project-session.js", () => ({ createProjectSession: mocks.session }));
vi.mock("../runtime/font-loader.js", () => ({ installStudioFontLoader: () => () => undefined }));
vi.mock("../runtime/workspace-owner.js", () => ({
  createWorkspaceOwner: (options: { createSession: (tab: unknown, change: unknown) => unknown }) => {
    mocks.createSession = options.createSession;
    return {
      mount: () => () => undefined, advance: () => () => undefined, subscribe: () => () => undefined,
      getSnapshot: () => mocks.snapshot, settleAll: async () => true,
      retryRecovery: async () => undefined,
    };
  },
}));
vi.mock("../components/CanvasRecoveryNotice.js", () => ({ CanvasRecoveryNotice: () => null }));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  mocks.owners.length = 0;
  mocks.session.mockClear();
});
const props = (accountKey: string) => ({ tabs: [], accountKey, lifetimeKey: "l", onTabChange: () => undefined, children: null });
function mount(element: React.ReactElement) {
  container = document.createElement("div");
  root = createRoot(container);
  act(() => root?.render(element));
}

test("one hydration owner per account is handed to every session with that account key", () => {
  mount(<StudioWorkspaceProvider {...props("user_1")} />);
  expect(mocks.owners).toHaveLength(1);
  mocks.createSession?.({ id: "t" } as CanvasWorkspaceTab, () => undefined);
  const [, , options] = mocks.session.mock.calls[0] as unknown as [unknown, unknown, { media: { media: unknown; accountKey: string } }];
  expect(options.media.media).toBe(mocks.owners[0]);
  expect(options.media.accountKey).toBe("user_1");
});

test("an account change disposes the old owner and builds a new one; unmount disposes the last", () => {
  mount(<StudioWorkspaceProvider {...props("user_1")} />);
  act(() => root?.render(<StudioWorkspaceProvider {...props("user_2")} />));
  expect(mocks.owners).toHaveLength(2);
  expect(mocks.owners[0]?.dispose).toHaveBeenCalledTimes(1);
  act(() => root?.unmount());
  root = null;
  expect(mocks.owners[1]?.dispose).toHaveBeenCalledTimes(1);
});

test("a StrictMode effect replay only fences; the same owner is kept", () => {
  mount(<StrictMode><StudioWorkspaceProvider {...props("user_1")} /></StrictMode>);
  expect(mocks.owners.length).toBeGreaterThanOrEqual(1);
  const kept = mocks.owners[mocks.owners.length - 1];
  expect(kept?.dispose.mock.calls.length ?? 0).toBeLessThanOrEqual(1);
  mocks.createSession?.({ id: "t" } as CanvasWorkspaceTab, () => undefined);
  const [, , options] = mocks.session.mock.calls[0] as unknown as [unknown, unknown, { media: { media: unknown } }];
  expect(mocks.owners).toContain(options.media.media);
});
