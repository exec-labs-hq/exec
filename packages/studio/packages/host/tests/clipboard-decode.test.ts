import { deflateRawSync, zstdCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ClipboardLimitError } from "@exec-studio/core/clipboard";
import { createClipboardDecoder } from "../src/ops/clipboard-decode";

const zeros = (bytes: number) => Buffer.alloc(bytes);

describe("clipboard decoder bounds", () => {
  it("decodes ordinary Deflate and Zstd", () => {
    const text = Buffer.from("hello clipboard");
    const decode = createClipboardDecoder(1024);
    expect(Buffer.from(decode("deflate", deflateRawSync(text))).toString()).toBe("hello clipboard");
    expect(Buffer.from(decode("zstd", zstdCompressSync(text))).toString()).toBe("hello clipboard");
  });

  it("refuses a Deflate bomb at the output cap", () => {
    const bomb = deflateRawSync(zeros(8 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(64 * 1024);
    expect(() => createClipboardDecoder(1024 * 1024)("deflate", bomb)).toThrow(ClipboardLimitError);
  });

  it("refuses a Zstd bomb at the output cap", () => {
    const bomb = zstdCompressSync(zeros(8 * 1024 * 1024));
    expect(() => createClipboardDecoder(1024 * 1024)("zstd", bomb)).toThrow(ClipboardLimitError);
  });

  it("shares one output budget across the schema and data chunks", () => {
    const decode = createClipboardDecoder(1000);
    decode("deflate", deflateRawSync(zeros(600)));
    expect(() => decode("deflate", deflateRawSync(zeros(600)))).toThrow(ClipboardLimitError);
  });

  it("refuses the real 192 MiB decoded ceiling without returning the bomb", () => {
    const bomb = deflateRawSync(zeros(220 * 1024 * 1024));
    const started = Date.now();
    expect(() => createClipboardDecoder()("deflate", bomb)).toThrow(ClipboardLimitError);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("refuses a Zstd frame that declares a window above the cap", () => {
    // Only the frame header matters: it declares the window before any data is decoded, so the frame
    // is built by hand instead of compressing hundreds of MiB. Magic, descriptor, window descriptor, one empty last block.
    const frame = (windowLog: number) => Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, (windowLog - 10) << 3, 0x01, 0x00, 0x00]);
    for (const windowLog of [29, 30]) {
      expect(() => createClipboardDecoder()("zstd", frame(windowLog))).toThrow(ClipboardLimitError);
    }
    // The same frame at the cap decodes, so the refusal above is about the window alone.
    expect(createClipboardDecoder()("zstd", frame(28)).length).toBe(0);
  });

  it("passes other decode failures through unchanged", () => {
    const decode = createClipboardDecoder(1024);
    expect(() => decode("deflate", Buffer.from("not deflate data"))).toThrow();
    let caught: unknown;
    try {
      decode("deflate", Buffer.from("not deflate data"));
    } catch (error) {
      caught = error;
    }
    expect(caught).not.toBeInstanceOf(ClipboardLimitError);
  });
});
