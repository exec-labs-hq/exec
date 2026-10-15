import type { StudioFileOperationStatus } from "./file-operation.js";
export const PNG_SCALES = [1, 2, 3] as const;
export type PngScale = (typeof PNG_SCALES)[number];
/** Contracts 1.3: export.code and export.fig accept 1..1,000 node ids. */
export const MAX_CODE_NODES = 1000;
export type ExportKind = "png" | "fig" | "jsx" | "tailwind";
export const EXPORT_KINDS: readonly { value: ExportKind; label: string }[] = [
  { value: "png", label: "PNG" },
  { value: "fig", label: "Figma" },
  { value: "jsx", label: "JSX" },
  { value: "tailwind", label: "Tailwind" },
];
/** Which file action the shared scope started, so each surface shows only its own status. */
export type ScopeAction = "export_png" | "export_fig" | "import_fig" | "replace_image";
/** The kinds that save through the native dialog, and the shared-scope action each one runs. */
export const FILE_ACTION: Partial<Record<ExportKind, ScopeAction>> = { png: "export_png", fig: "export_fig" };
export interface Notice {
  tone: "info" | "error";
  text: string;
}
/** A reason the current selection cannot be exported as `kind`, or null. */
export function exportHint(kind: ExportKind, count: number): string | null {
  if (kind === "png") {
    return count === 1 ? null : "Select one layer to export a PNG.";
  }
  if (kind === "fig") {
    if (count === 0) return "Select a layer to export a Figma file.";
    return count > MAX_CODE_NODES ? "Select fewer layers to export a Figma file." : null;
  }
  if (count === 0) return "Select a layer to export its code.";
  return count > MAX_CODE_NODES
    ? "Select fewer layers to export their code."
    : null;
}
const COPY: Record<ScopeAction, Record<"pending" | "completed" | "failed", string>> = {
  export_png: {
    pending: "Choose where to save the image.",
    completed: "Image exported.",
    failed: "This image could not be exported. Try again.",
  },
  export_fig: {
    pending: "Choose where to save the Figma file.",
    completed: "Figma file exported.",
    failed: "This Figma file could not be exported. Try again.",
  },
  import_fig: {
    pending: "Choose a Figma file to add.",
    completed: "Figma file added.",
    failed: "This Figma file could not be added. Try again.",
  },
  replace_image: {
    pending: "Choose a replacement image.",
    completed: "Image replaced.",
    failed: "This image could not be replaced. Try again.",
  },
};
/** Safe user copy for a native file-operation status; cancelled and idle show nothing. */
export function fileOperationNotice(
  action: ScopeAction | null,
  status: StudioFileOperationStatus | null,
): Notice | null {
  if (!action || !status || status.state === "cancelled") return null;
  const text = COPY[action][status.state];
  return { tone: status.state === "failed" ? "error" : "info", text };
}
