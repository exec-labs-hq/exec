import { readBytes } from "@exec-studio/project/files";
import { MAX_GLB_BYTES, MAX_SCENE3D_WIRE_BYTES, validateGlbBytes, validateScene3D } from "exec-video/scene3d";
import { MotionImportError } from "exec-video/motion";

/** Rejects hostile 3D payloads before any package file is copied into a project. */
export async function verifyPackage3DContent(
  directory: string,
  dependencies: readonly { file: string }[],
  check: () => Promise<void>,
): Promise<void> {
  for (const { file } of dependencies) {
    const isScene = file.endsWith(".motion3d"), isGlb = file.endsWith(".glb");
    if (!isScene && !isGlb) continue;
    await check();
    const bytes = await readBytes(directory, file, isGlb ? MAX_GLB_BYTES : MAX_SCENE3D_WIRE_BYTES, true).catch(() => undefined);
    if (!bytes) throw new MotionImportError("invalid", "A 3D file in the Exec motion project is missing or too large.");
    if (isGlb) {
      if (!validateGlbBytes(bytes).ok) throw new MotionImportError("invalid", "A 3D model in the Exec motion project is not supported.");
      continue;
    }
    let parsed: unknown;
    try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { parsed = undefined; }
    if (!validateScene3D(parsed).ok) throw new MotionImportError("invalid", "A 3D scene in the Exec motion project is invalid.");
  }
}
