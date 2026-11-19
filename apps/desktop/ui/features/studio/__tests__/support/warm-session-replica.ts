import { beforeAll } from "vitest";

/**
 * The session replica loads lazily after the first authoritative open. Warming the module once per file keeps a
 * cold transform from racing the fixed `vi.waitFor` budget of tests that wait for a ready project.
 */
beforeAll(async () => {
  await import("../../runtime/session-replica.js");
}, 120_000);
