import { deflateRawSync, zstdCompressSync, constants } from "node:zlib";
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
    const data = Buffer.alloc(300 * 1024 * 1024);
    const wide = zstdCompressSync(data, {
      params: {
        [constants.ZSTD_c_windowLog]: 30,
        [constants.ZSTD_c_enableLongDistanceMatching]: 1,
      },
    });
    expect(() => createClipboardDecoder()("zstd", wide)).toThrow(ClipboardLimitError);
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
