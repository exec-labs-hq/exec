import { studioMediaReplace } from "../../../platform/tauri/studio/media.js";

export type ReplaceImageArgs = Parameters<typeof studioMediaReplace>[0];
/** A wrapper only; the platform driver owns the native invocation. */
export const replaceImage = studioMediaReplace;
