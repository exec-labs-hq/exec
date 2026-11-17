import { constants, inflateRawSync, zstdDecompressSync } from "node:zlib";
import { ClipboardLimitError, type ClipboardDecode } from "@exec-studio/core/clipboard";
import { HostError } from "../errors";
import { CLIPBOARD_DECODED_BYTES, CLIPBOARD_ZSTD_WINDOW_LOG } from "./clipboard-limits";

/** Node's own decompressors with a decoded-output cap shared by every chunk of one payload. */
export function createClipboardDecoder(limit = CLIPBOARD_DECODED_BYTES): ClipboardDecode {
  if (typeof zstdDecompressSync !== "function")
    throw new HostError("unavailable", "Canvas paste is unavailable in this version.");
  let remaining = limit;
  return (format, bytes) => {
    const options = { maxOutputLength: Math.max(1, remaining) };
    let output: Uint8Array;
    try {
      output =
        format === "zstd"
          ? zstdDecompressSync(bytes, {
              ...options,
              params: { [constants.ZSTD_d_windowLogMax]: CLIPBOARD_ZSTD_WINDOW_LOG },
            })
          : inflateRawSync(bytes, options);
    } catch (error) {
      const code = (error as { code?: string }).code ?? "";
      if (code === "ERR_BUFFER_TOO_LARGE" || /window/i.test(code))
        throw new ClipboardLimitError();
      throw error;
    }
    remaining -= output.length;
    if (remaining < 0) throw new ClipboardLimitError();
    return new Uint8Array(output.buffer, output.byteOffset, output.length);
  };
}
