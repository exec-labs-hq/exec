import { describe, expect, it } from "vitest";
import { EXEC_VIDEO_PACKAGE, EXEC_VIDEO_VERSION } from "exec-video";

describe("exec-video studio host consumer wiring", () => {
  it("imports package metadata from exec-video", () => {
    expect(EXEC_VIDEO_PACKAGE).toBe("exec-video");
    expect(EXEC_VIDEO_VERSION).toBe("0.0.1");
  });
});
