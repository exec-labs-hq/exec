import { createHash, randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import * as v from "valibot";
import type { Projects } from "./projects";
import { HostError } from "./errors";
import { consumeExchange } from "./checked-exchange";
import { MAX_EXCHANGE_BYTES } from "./media-limits";
import { publishExchange } from "./publish-exchange";
const marker = v.strictObject({
  file: v.pipe(
    v.string(),
    v.regex(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    ),
  ),
  projectId: v.string(),
  bytes: v.pipe(
    v.number(),
    v.integer(),
    v.minValue(1),
    v.maxValue(MAX_EXCHANGE_BYTES),
  ),
  sha256: v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/)),
});
export class BlobExchange {
  private readonly outgoing = new Map<string, string>();
  private preparing = 0;
  constructor(private readonly projects: Projects) {}
  async receive(
    value: Record<string, unknown>,
    assertLive: () => void = () => undefined,
  ): Promise<unknown> {
    assertLive();
    if (!Object.hasOwn(value, "file")) return value;
    const parsed = v.safeParse(marker, value);
    if (!parsed.success) {
      // A malformed marker may admit an inode for cleanup, never a payload read.
      const file = v.safeParse(marker.entries.file, value.file);
      if (file.success && typeof value.projectId === "string") {
        const session = this.projects.sessions.get(value.projectId);
        if (session)
          await consumeExchange(
            session.blobDir,
            file.output,
            undefined,
            () => undefined,
            assertLive,
          ).catch((error: unknown) => {
            if (error instanceof HostError && error.code === "timeout")
              throw error;
          });
      }
      throw new HostError(
        "invalid_arguments",
        "Canvas file exchange is invalid.",
      );
    }
    const entry = parsed.output;
    const session = this.projects.get(entry.projectId);
    return consumeExchange(
      session.blobDir,
      entry.file,
      entry.bytes,
      (bytes) => {
        if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256)
          throw new HostError(
            "invalid_arguments",
            "Canvas file exchange does not match.",
          );
        return JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        );
      },
      assertLive,
    );
  }
  async send(projectId: string, value: unknown) {
    for (const [id, target] of [...this.outgoing]) {
      try {
        await lstat(target);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          if (this.outgoing.get(id) === target) this.outgoing.delete(id);
        } else {
          throw new HostError(
            "unavailable",
            "Canvas files could not be checked.",
          );
        }
      }
    }
    if (this.outgoing.size + this.preparing >= 16)
      throw new HostError("busy", "Too many canvas files are pending.");
    this.preparing++;
    try {
      const session = this.projects.get(projectId);
      const bytes = Buffer.from(JSON.stringify(value));
      if (bytes.length > MAX_EXCHANGE_BYTES)
        throw new HostError("too_large", "Canvas response is too large.");
      const file = randomUUID();
      const target = await publishExchange(session.blobDir, file, bytes);
      this.outgoing.set(file, target);
      return {
        file,
        projectId,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    } finally {
      // Transfer to the existing outgoing map or release an unpublished writer.
      this.preparing--;
    }
  }
}
