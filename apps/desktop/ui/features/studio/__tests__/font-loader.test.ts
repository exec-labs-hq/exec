import { beforeEach, expect, test, vi } from "vitest";
import {
  createStudioFontLoader,
  installStudioFontLoader,
  MAX_FONT_FACE_BYTES,
} from "../runtime/font-loader.js";

const native = vi.hoisted(() => ({ list: vi.fn(), bytes: vi.fn() }));
const manager = vi.hoisted(() => ({ setHostFontLoader: vi.fn() }));
vi.mock("../../../platform/tauri/studio/fonts.js", () => ({
  studioFontsList: native.list,
  studioFontBytes: native.bytes,
}));
vi.mock("@exec-studio/core/text/fonts", () => ({ fontManager: manager }));

const catalog = {
  families: [
    {
      family: "Fira Sans",
      fontId: "font-family-1",
      styles: [
        { name: "Regular", fontId: "font-regular", faceIndex: 0 },
        { name: "Bold", fontId: "font-bold", faceIndex: 0 },
      ],
    },
  ],
};
const encoded = (bytes: number[]) => Buffer.from(bytes).toString("base64");

beforeEach(() => {
  vi.clearAllMocks();
  native.list.mockResolvedValue(catalog);
});

test("selects the exact style id, caches only the catalog and returns exact face bytes", async () => {
  native.bytes.mockResolvedValue({ bytes: encoded([1, 2, 3, 4]) });
  const load = createStudioFontLoader(() => true);
  const face = await load("Fira Sans", "Bold");
  expect([...new Uint8Array(face!)]).toEqual([1, 2, 3, 4]);
  expect(native.bytes).toHaveBeenCalledWith({ font_id: "font-bold" });
  await load("Fira Sans", "Regular");
  expect(native.list).toHaveBeenCalledOnce();
  expect(native.bytes).toHaveBeenLastCalledWith({ font_id: "font-regular" });
  expect(native.bytes).toHaveBeenCalledTimes(2);
});

test("unknown family or style is unavailable without a byte request", async () => {
  const load = createStudioFontLoader(() => true);
  expect(await load("Missing", "Regular")).toBeNull();
  expect(await load("Fira Sans", "Italic")).toBeNull();
  expect(native.bytes).not.toHaveBeenCalled();
});

test("a face above the eight MiB ceiling is unavailable before and after decoding", async () => {
  const load = createStudioFontLoader(() => true);
  native.bytes.mockResolvedValueOnce({
    bytes: "A".repeat(Math.ceil(MAX_FONT_FACE_BYTES / 3) * 4 + 4),
  });
  expect(await load("Fira Sans", "Regular")).toBeNull();
  const exact = Buffer.alloc(MAX_FONT_FACE_BYTES + 1).toString("base64");
  native.bytes.mockResolvedValueOnce({ bytes: exact });
  expect(await load("Fira Sans", "Regular")).toBeNull();
});

test("retirement before dispatch, after the catalog and after bytes cannot publish a face", async () => {
  let current = false;
  const load = createStudioFontLoader(() => current);
  expect(await load("Fira Sans", "Regular")).toBeNull();
  expect(native.list).not.toHaveBeenCalled();
  current = true;
  let release!: () => void;
  native.list.mockReturnValueOnce(
    new Promise((resolve) => {
      release = () => resolve(catalog);
    }),
  );
  const afterCatalog = load("Fira Sans", "Regular");
  current = false;
  release();
  expect(await afterCatalog).toBeNull();
  expect(native.bytes).not.toHaveBeenCalled();
  current = true;
  native.bytes.mockImplementationOnce(async () => {
    current = false;
    return { bytes: encoded([9]) };
  });
  expect(await createStudioFontLoader(() => current)("Fira Sans", "Regular")).toBeNull();
});

test("a failed catalog is not cached and the next load asks again", async () => {
  native.list.mockRejectedValueOnce(new Error("offline"));
  native.bytes.mockResolvedValue({ bytes: encoded([7]) });
  const load = createStudioFontLoader(() => true);
  expect(await load("Fira Sans", "Regular")).toBeNull();
  expect(await load("Fira Sans", "Regular")).not.toBeNull();
  expect(native.list).toHaveBeenCalledTimes(2);
});

test("the provider removes only the exact loader it installed", () => {
  const removeFirst = installStudioFontLoader(() => true);
  const first = manager.setHostFontLoader.mock.calls[0]?.[0];
  expect(typeof first).toBe("function");
  const removeSecond = installStudioFontLoader(() => true);
  const second = manager.setHostFontLoader.mock.calls[1]?.[0];
  expect(typeof second).toBe("function");
  expect(second).not.toBe(first);
  removeFirst();
  expect(manager.setHostFontLoader).toHaveBeenCalledTimes(2);
  removeSecond();
  expect(manager.setHostFontLoader).toHaveBeenLastCalledWith(null);
  removeSecond();
  expect(manager.setHostFontLoader).toHaveBeenCalledTimes(3);
});
