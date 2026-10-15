import { createHash } from "node:crypto";
import * as v from "valibot";
import { HostError } from "./errors";
import { consumeExchange } from "./checked-exchange";
import {
  fontManifest,
  manifestMarker,
  type FontManifest,
  type ManifestMarker,
} from "./font-schema";

const invalid = () =>
  new HostError("invalid_arguments", "Canvas font manifest is invalid.");

export async function consumeFontManifest(
  dir: string,
  marker: ManifestMarker,
  assertLive: () => void,
): Promise<FontManifest> {
  if (!v.safeParse(manifestMarker, marker).success) throw invalid();
  try {
    return await consumeExchange(
      dir,
      marker.file,
      marker.bytes,
      (bytes) => {
        if (createHash("sha256").update(bytes).digest("hex") !== marker.sha256)
          throw invalid();
        const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        const result = v.safeParse(fontManifest, value);
        if (!result.success) throw invalid();
        return result.output;
      },
      assertLive,
    );
  } catch (error) {
    if (error instanceof HostError && error.code !== "invalid_arguments") throw error;
    throw invalid();
  }
}
