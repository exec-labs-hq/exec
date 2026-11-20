import { invokeFinite } from "../client.js";
import { isBrowserPreview } from "../runtime.js";
import type {
  StudioFileOperationStart,
  StudioFileOperationStatus,
} from "./file-operation.js";
const call = <T>(name: string, args: Record<string, unknown>) =>
  isBrowserPreview
    ? Promise.reject(
        new Error("Canvases are unavailable in the browser preview."),
      )
    : invokeFinite<T>(name, args);
export const exportCode = (args: {
  project_id: string;
  node_ids: string[];
  format: "jsx" | "tailwind";
}) => call<{ code: string }>("studio_export_code", args);
export const exportPng = (args: {
  project_id: string;
  scale: number;
} & ({ node_id: string; page_id?: never } | { page_id: string; node_id?: never })) =>
  call<StudioFileOperationStart>("studio_export_png", args);
/** Saves the layers as a Figma `.fig` through the native save dialog; no path or bytes cross IPC. */
export const exportFig = (args: {
  project_id: string;
  node_ids: string[];
}) => call<StudioFileOperationStart>("studio_export_fig", args);
/** Adds a `.fig` chosen in the native open dialog as one undoable step; no path or bytes cross IPC. */
export const importFig = (args: {
  project_id: string;
  client_id: string;
}) => call<StudioFileOperationStart>("studio_import_fig", args);
export const duplicateCanvas = (args: {
  thread_id: string;
  project_id: string;
  client_id: string;
  title: string;
}) => call<StudioFileOperationStart>("studio_project_duplicate", args);
export const revealCanvas = (args: { thread_id: string; slug: string }) =>
  call<Record<string, never>>("studio_project_reveal", args);
export const copyCanvasPath = (args: { thread_id: string; slug: string }) =>
  call<Record<string, never>>("studio_project_copy_path", args);
export const fileOperationResult = (operation_token: string) =>
  call<StudioFileOperationStatus>("studio_file_operation_result", {
    operation_token,
  });
export const cancelFileOperation = (operation_token: string) =>
  call<Record<string, never>>("studio_file_operation_cancel", {
    operation_token,
  });
