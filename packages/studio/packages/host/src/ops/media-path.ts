import { mediaRelativePath } from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import { computeImageHash } from "@exec-studio/scene-graph";
import { HostError } from "../errors";
import { MAX_MEDIA_FILE_BYTES } from "../media-limits";
import type { ProjectSession } from "../session";

/**
 * Collect paths synchronously during serialization, then verify their current files before publishing
 * the result. Metadata and decoded image caches cannot prove that a file still exists or is unchanged.
 */
export function mediaPathsFor(session: ProjectSession, requireRegistered = false) {
  const requested = new Map<string, { path: string; bytes: unknown }>();
  const pathOf = (hash: string): string | undefined => {
    const record = session.project.media.get(hash);
    const ext = record?.get("ext");
    if (typeof ext !== "string") {
      if (requireRegistered)
        throw new HostError("not_found", "Canvas image has no registered file.", { hash });
      return undefined;
    }
    const path = mediaRelativePath(hash, ext);
    requested.set(hash, { path, bytes: record?.get("bytes") });
    return path;
  };
  return {
    pathOf,
    async verify() {
      // One bounded read per unique hash, without retaining bytes or caching availability across calls.
      for (const [hash, { path, bytes: expectedBytes }] of requested) {
        session.assertLive();
        const bytes = await readBytes(session.dir, path, MAX_MEDIA_FILE_BYTES, true)
          .catch(() => undefined);
        session.assertLive();
        if (!bytes || bytes.length !== expectedBytes || computeImageHash(bytes) !== hash)
          throw new HostError(
            "not_found",
            "Canvas image is missing or has changed. Restore its file and try again.",
            { path },
          );
      }
      session.assertLive();
    },
  };
}
