/**
 * File-attachment helpers for the workspace prompt.
 *
 * Attachments are path references or in-memory pasted text, not uploads. The
 * prompt holds them as lightweight chips. File paths merge into the submitted
 * text, while pasted text is materialized by the native conversation store.
 * This keeps the composer readable without exposing private storage paths.
 */

import { useEffect } from "react";

export const MAX_ATTACHMENTS = 10;
export const MAX_PATH_LENGTH = 4096;
export const LARGE_PASTE_CHARACTER_THRESHOLD = 200;

/**
 * The fixed, content-free label a pasted-text attachment carries in the
 * transcript. Producers and `parseMessageAttachments` share this constant so a
 * pasted body is classified the same way on the way out and the way back in.
 */
export const PASTED_TEXT_ATTACHMENT_NAME = "Pasted text.txt";

export interface PromptPathAttachment {
  kind: "path";
  /** Stable id so a duplicated path is one chip and removal is precise. */
  id: string;
  /** Absolute or home-relative reference as the person supplied it, trimmed. */
  path: string;
  /** Last segment for the chip label (e.g. `Screenshot 2026-09-02 at 1.03.39 AM.png`). */
  name: string;
}

export interface PromptPastedTextAttachment {
  kind: "pasted-text";
  /** Stable id so removal is precise. */
  id: string;
  /** Fixed file-style label shown without exposing clipboard contents. */
  name: typeof PASTED_TEXT_ATTACHMENT_NAME;
  /** Original clipboard text, held only until the attachment is sent or removed. */
  text: string;
}

export type PromptAttachment = PromptPathAttachment | PromptPastedTextAttachment;

function fileNameFromPath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return trimmed;
  const withoutTrailing = trimmed.replace(/\/+$/, "");
  const segments = withoutTrailing.split(/[\\/]/);
  const last = segments[segments.length - 1];
  return last && last.length > 0 ? last : withoutTrailing;
}

function normalizePath(path: string): string {
  return path.trim().replace(/\/+$/, "");
}

function createId(): string {
  if (typeof crypto !== "undefined" && typeof (crypto as unknown as { randomUUID?: () => string }).randomUUID === "function") {
    return (crypto as unknown as { randomUUID: () => string }).randomUUID!();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/** Whether a raw string could be a file reference we should keep as a chip. */
function isPathLike(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_PATH_LENGTH) return false;
  // Require a slash so arbitrary words are not captured.
  if (!trimmed.includes("/") && !trimmed.includes("\\")) return false;
  // Exclude bare slash.
  if (trimmed === "/" || trimmed === "\\") return false;
  return true;
}

export function createPromptAttachment(path: string): PromptPathAttachment | null {
  const normalized = normalizePath(path);
  if (!normalized || normalized.length > MAX_PATH_LENGTH) return null;
  if (!isPathLike(normalized)) return null;
  const name = fileNameFromPath(normalized) || normalized;
  return { kind: "path", id: createId(), path: normalized, name };
}

/**
 * Create the virtual attachment used for a large plain-text paste.
 *
 * The body stays in memory only until submit. Native code then persists it as
 * a conversation-owned file and gives the harness that private file path.
 */
export function createPastedTextAttachment(text: string): PromptPastedTextAttachment | null {
  if (!text.trim() || text.length <= LARGE_PASTE_CHARACTER_THRESHOLD) return null;
  return { kind: "pasted-text", id: createId(), name: PASTED_TEXT_ATTACHMENT_NAME, text };
}

/** Merge new raw paths into an existing list, deduping by normalized path and capping count. */
export function mergeAttachments(
  existing: readonly PromptAttachment[],
  nextPaths: readonly string[],
): PromptAttachment[] {
  if (nextPaths.length === 0) return [...existing];
  const seen = new Set(
    existing
      .filter((item): item is PromptPathAttachment => item.kind === "path")
      .map((item) => item.path),
  );
  const result = [...existing];
  for (const raw of nextPaths) {
    if (result.length >= MAX_ATTACHMENTS) break;
    const attachment = createPromptAttachment(raw);
    if (!attachment) continue;
    if (seen.has(attachment.path)) continue;
    seen.add(attachment.path);
    result.push(attachment);
  }
  return result;
}

/** Add one virtual text attachment while preserving the shared attachment cap. */
export function mergePastedTextAttachment(
  existing: readonly PromptAttachment[],
  attachment: PromptPastedTextAttachment,
): PromptAttachment[] {
  if (existing.length >= MAX_ATTACHMENTS) return [...existing];
  return [...existing, attachment];
}

/** Longest tail a chip keeps intact, sized to hold `10.48.00 AM.png`. */
const MAX_TAIL = 16;
/** Below this a name is short enough to show whole. */
const MIN_TRUNCATE = 18;

/**
 * Split a file name so a chip can truncate the head and keep the tail.
 *
 * A person attaching two screenshots taken minutes apart needs the timestamp,
 * which is exactly what a plain end-truncation throws away. The cut prefers a
 * word boundary so the tail is a whole fragment (`4.10.40 PM.png`) rather than
 * a fragment of one.
 */
export function splitAttachmentName(name: string): { head: string; tail: string } {
  if (name.length <= MIN_TRUNCATE) return { head: name, tail: "" };
  for (let i = 0; i < name.length; i += 1) {
    if (name[i] !== " ") continue;
    const tail = name.slice(i + 1);
    if (tail.length <= MAX_TAIL) return { head: name.slice(0, i + 1), tail };
  }
  return { head: name.slice(0, name.length - MAX_TAIL), tail: name.slice(-MAX_TAIL) };
}

export function removeAttachment(
  attachments: readonly PromptAttachment[],
  id: string,
): PromptAttachment[] {
  return attachments.filter((item) => item.id !== id);
}

/**
 * The single source of truth for the attachment header line.
 *
 * `attachmentsBlock`, `formatAttachmentDisplayForSubmit`, and
 * `parseMessageAttachments` all route the header through this pair so the emit
 * and parse formats can never silently drift. The round-trip test in
 * attachment-card.test.ts guards the contract.
 */
function attachmentHeading(count: number): string {
  return count === 1 ? "Attached 1 file:" : `Attached ${count} files:`;
}
const ATTACHMENT_HEADING_PATTERN = /^Attached \d+ files?:\r?\n/;

/** UTF-8 byte length: the same unit the native artifact store reports. */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * The line that tells the agent an attachment happened.
 *
 * A bare list of paths reads like part of the sentence a person typed. One
 * labelled line makes the intent unambiguous - these paths were attached, they
 * are not something the agent has to infer - and the count tells it how many to
 * expect before it starts reading.
 */
function attachmentsBlock(attachments: readonly PromptAttachment[]): string {
  if (attachments.length === 0) return "";
  const heading = attachmentHeading(attachments.length);
  return [
    heading,
    ...attachments.map((item) => (
      item.kind === "pasted-text"
        ? `${item.name}:\n${item.text}`
        : item.path
    )),
  ].join("\n");
}

/** Pasted bodies use a native file hand-off rather than an inline prompt body. */
export function pastedTextAttachments(
  attachments: readonly PromptAttachment[],
): PromptPastedTextAttachment[] {
  return attachments.filter(
    (attachment): attachment is PromptPastedTextAttachment => attachment.kind === "pasted-text",
  );
}

/** Existing file attachments remain direct path references in the agent prompt. */
export function formatPathAttachmentsForSubmit(
  attachments: readonly PromptAttachment[],
  typedValue: string,
): string {
  return formatAttachmentsForSubmit(
    attachments.filter(
      (attachment): attachment is PromptPathAttachment => attachment.kind === "path",
    ),
    typedValue,
  );
}

/**
 * The transcript names pasted files but never leaks their private storage
 * location or repeats their clipboard body. Native code replaces each label
 * with its owned absolute path only in the harness request.
 */
export function formatAttachmentDisplayForSubmit(
  attachments: readonly PromptAttachment[],
  typedValue: string,
): string {
  if (attachments.length === 0) return typedValue.trim();
  const heading = attachmentHeading(attachments.length);
  const names = attachments.map((attachment) => (
    attachment.kind === "pasted-text" ? attachment.name : attachment.path
  ));
  const block = [heading, ...names].join("\n");
  const trimmed = typedValue.trim();
  return trimmed ? `${block}\n\n${trimmed}` : block;
}

export interface ParsedAttachment {
  raw: string;
  name: string;
  path?: string;
  isPastedText: boolean;
}

export interface ParsedMessageAttachments {
  hasAttachments: boolean;
  attachments: ParsedAttachment[];
  cleanPrompt: string;
}

/**
 * The exact inverse of `formatAttachmentDisplayForSubmit`: split a stored user
 * message back into its attachment chips and the human prompt.
 *
 * The producer only ever emits two shapes per line - the fixed pasted-text
 * label, or an absolute file path - so classification is a direct match rather
 * than a heuristic guess. Backward compatible: a message that does not begin
 * with the attachment header is returned whole as `cleanPrompt`.
 */
export function parseMessageAttachments(
  textContent: string | null | undefined,
): ParsedMessageAttachments {
  if (!textContent) {
    return { hasAttachments: false, attachments: [], cleanPrompt: '' };
  }

  const match = textContent.match(ATTACHMENT_HEADING_PATTERN);
  if (!match) {
    return { hasAttachments: false, attachments: [], cleanPrompt: textContent };
  }

  const afterHeading = textContent.slice(match[0].length);
  const separatorIndex = afterHeading.search(/\r?\n\r?\n/);

  const rawAttachmentsBlock =
    separatorIndex === -1 ? afterHeading : afterHeading.slice(0, separatorIndex);
  const cleanPrompt =
    separatorIndex === -1 ? '' : afterHeading.slice(separatorIndex).trim();

  const lines = rawAttachmentsBlock
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return { hasAttachments: false, attachments: [], cleanPrompt: textContent };
  }

  return {
    hasAttachments: true,
    attachments: lines.map(parseAttachmentLine),
    cleanPrompt,
  };
}

/** Classify one attachment line emitted by the display formatter. */
function parseAttachmentLine(line: string): ParsedAttachment {
  if (line === PASTED_TEXT_ATTACHMENT_NAME) {
    return { raw: line, name: PASTED_TEXT_ATTACHMENT_NAME, isPastedText: true };
  }
  // Every other line is an absolute path the producer wrote verbatim.
  return { raw: line, name: fileNameFromPath(line) || line, path: line, isPastedText: false };
}

/**
 * Attachments are sent ahead of the typed message, similar to `withContext`.
 * When both are present the order is: attachments, context, typed prompt.
 * Keeping them separate preserves the person's words while guaranteeing the
 * harness sees every referenced path.
 */
export function formatAttachmentsForSubmit(
  attachments: readonly PromptAttachment[],
  typedValue: string,
): string {
  const block = attachmentsBlock(attachments);
  const trimmed = typedValue.trim();
  if (!block) return trimmed;
  if (!trimmed) return block;
  return `${block}\n\n${trimmed}`;
}

/**
 * Extract candidate file paths from a free-form string.
 *
 * - Quoted paths `'.../with spaces/...'` or `".../with spaces/..."` are
 *   extracted whole, including spaces.
 * - Unquoted absolute/home-relative tokens `~/...`, `/...` without spaces are
 *   extracted as tokens.
 * Returns the distinct paths found and the text with those substrings removed.
 */
export function extractPathsFromText(text: string): { paths: string[]; remaining: string } {
  const paths: string[] = [];
  let remaining = text;
  const seen = new Set<string>();

  // Quoted: ' /abs/with spaces/file.png ' or " /abs/with spaces/file.png "
  const quotedRe = /(['"])([^'"]*\/[^'"]*)\1/g;
  let match: RegExpExecArray | null;
  quotedRe.lastIndex = 0;
  while ((match = quotedRe.exec(text)) !== null) {
    const fullMatch = match[0];
    const candidate = (match[2] ?? "").trim();
    if (!candidate || seen.has(candidate) || !isPathLike(candidate)) continue;
    seen.add(candidate);
    paths.push(candidate);
    remaining = remaining.replace(fullMatch, " ");
  }

  // Unquoted: tokens starting with / or ~/ and containing no whitespace/quotes.
  // Example: /var/folders/abc/file.txt , ~/Documents/report.pdf
  const unquotedRe = /(?:^|\s)((?:~)?\/[^\s'"]+)/g;
  unquotedRe.lastIndex = 0;
  while ((match = unquotedRe.exec(text)) !== null) {
    const candidate = (match[1] ?? "").trim();
    if (!candidate || seen.has(candidate) || !isPathLike(candidate)) continue;
    if (candidate.length <= 1) continue;
    // Single-segment slash commands like `/help` must not become attachments.
    // Require either an additional slash segment or a dot (file extension) for
    // unquoted single-segment tokens.
    const hasAdditionalSlash = candidate.indexOf("/", 1) !== -1;
    const hasDot = candidate.includes(".");
    if (!hasAdditionalSlash && !hasDot) continue;
    // Ignore tokens that end with punctuation that is likely sentence punctuation,
    // but keep the core path (trim trailing punctuation).
    const cleaned = candidate.replace(/[.,;:!?]+$/, "");
    if (!cleaned || seen.has(cleaned) || !isPathLike(cleaned)) {
      if (candidate !== cleaned && !seen.has(candidate)) {
        // Keep original if cleaned was empty
      } else continue;
    }
    const effective = cleaned.length > 1 ? cleaned : candidate;
    if (seen.has(effective)) continue;
    seen.add(effective);
    paths.push(effective);
    remaining = remaining.replace(candidate, " ");
  }

  remaining = remaining.replace(/\s+/g, " ").trim();
  return { paths, remaining };
}

/**
 * Pull file paths from a drag DataTransfer, handling:
 * - files with a native `path` (Tauri) or fallback to name,
 * - `text/plain` containing quoted or unquoted paths,
 * - `text/uri-list` with `file://` URLs.
 */
export function extractPathsFromDataTransfer(dataTransfer: DataTransfer): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();

  const pushPath = (raw: string): void => {
    const trimmed = raw.trim().replace(/^file:\/\//, "");
    if (!trimmed || seen.has(trimmed)) return;
    const decoded = (() => {
      try {
        return decodeURI(trimmed);
      } catch {
        return trimmed;
      }
    })();
    const normalized = decoded.replace(/^['"]|['"]$/g, "").trim();
    if (!normalized || seen.has(normalized) || !isPathLike(normalized)) return;
    if (normalized.length > MAX_PATH_LENGTH) return;
    seen.add(normalized);
    paths.push(normalized);
  };

  // Files (Tauri exposes `path`, browsers expose only `name`)
  if (dataTransfer.files && dataTransfer.files.length > 0) {
    for (let index = 0; index < dataTransfer.files.length; index += 1) {
      const file = dataTransfer.files[index] as File & { path?: string };
      if (!file) continue;
      const nativePath = (file as { path?: string }).path;
      if (nativePath && typeof nativePath === "string" && nativePath.trim()) {
        pushPath(nativePath);
      } else if (file.name && dataTransfer.files.length === 1) {
        // Single file without native path: keep behavior permissive for browser preview
        // by not fabricating a slash-prefixed path. Only push if it already looks like a path.
        // Otherwise ignore - the user can still type the path.
      }
    }
  }

  const plain = dataTransfer.getData("text/plain");
  if (plain && plain.trim()) {
    const { paths: textPaths } = extractPathsFromText(plain);
    for (const candidate of textPaths) pushPath(candidate);
    // If plain is a single absolute path with spaces without quotes (e.g. dragged from Finder
    // as plain text), `extractPathsFromText` would truncate at first space. Handle that
    // case by treating the entire plain string as a path when it starts with / and has no
    // newlines and was not already captured.
    const trimmedPlain = plain.trim();
    const singleLine = !trimmedPlain.includes("\n");
    const startsLikePath = trimmedPlain.startsWith("/") || trimmedPlain.startsWith("~/") || trimmedPlain.startsWith("file://");
    if (singleLine && startsLikePath && trimmedPlain.includes("/") && textPaths.length === 0) {
      pushPath(trimmedPlain);
    } else if (singleLine && startsLikePath && trimmedPlain.includes("/") && textPaths.length > 0) {
      // If we captured a prefix due to spaces, prefer the full plain text when it is longer and still path-like.
      // Example: "/var/.../Screenshot 2026-09-02 at 1.03.39 AM.png" (without quotes)
      // would be captured as "/var/.../Screenshot" only. Prefer the full string in that case.
      const longestCaptured = textPaths.reduce((longest, candidate) => (candidate.length > longest.length ? candidate : longest), "");
      if (trimmedPlain.length > longestCaptured.length + 3 && isPathLike(trimmedPlain.replace(/^['"]|['"]$/g, ""))) {
        // Replace truncated entries with the full path.
        paths.length = 0;
        seen.clear();
        pushPath(trimmedPlain);
        // Also handle Tauri file paths already added - keep them.
        // Re-add any file paths that were native
        if (dataTransfer.files && dataTransfer.files.length > 0) {
          for (let index = 0; index < dataTransfer.files.length; index += 1) {
            const file = dataTransfer.files[index] as File & { path?: string };
            const nativePath = (file as { path?: string }).path;
            if (nativePath) pushPath(nativePath);
          }
        }
      }
    }
  }

  const uriList = dataTransfer.getData("text/uri-list");
  if (uriList && uriList.trim()) {
    const lines = uriList
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((line) => !line.startsWith("#"));
    for (const line of lines) {
      if (line.startsWith("file://")) pushPath(line);
    }
  }

  return paths;
}

/**
 * Tauri-native file drop hook. In Tauri, Finder/Explorer drops do not fire
 * DOM `drop` with `DataTransfer.files[].path`; instead the window emits
 * `tauri://drag-*` events with absolute paths. This hook bridges those events
 * into the same `mergeAttachments` flow so drag works universally:
 * - home (HarnessComposer `layout="home"`)
 * - live workspace (HarnessComposer `layout="docked"`)
 * - plan page (PlanComposer)
 *
 * In browser preview (`vite --open`) the hook is a no-op and DOM handlers
 * handle the drop.
 *
 * The hook is intentionally window-scoped: any file dropped anywhere in the
 * console window while a composer is mounted is treated as an attachment for
 * that composer. This is more forgiving than requiring pixel-perfect hit
 * testing against the composer's bounding rect and matches the user's mental
 * model of "drop on the prompt".
 */
export function useTauriFileDrop(
  onPaths: (paths: string[]) => void,
  onDragOverChange?: (over: boolean) => void,
  composerRef?: React.RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;

    let unlisten: (() => void) | undefined;
    let cancelled = false;

    const isComposerVisible = (): boolean => {
      if (!composerRef) return true;
      const el = composerRef.current;
      if (!el) return false;
      // `hidden` attribute or `display:none` makes rect zero and offsetParent null.
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      // Also check offsetParent for hidden ancestors; fallback to rect check for
      // Tauri's `hidden` handling which may still have rect.
      if (el.offsetParent === null) {
        // `fixed` or `absolute` elements have null offsetParent even when visible,
        // so also check computed style.
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") return false;
        // If still not sure, rely on rect non-zero which we already checked.
      }
      // Check if the composer is inside a `[hidden]` container.
      let parent: HTMLElement | null = el.parentElement;
      while (parent) {
        if (parent.hasAttribute("hidden")) return false;
        if (parent.style.display === "none") return false;
        parent = parent.parentElement;
      }
      return true;
    };

    const attach = async (): Promise<void> => {
      try {
        // Prefer webviewWindow API, fallback to window API, then to `listen`.
        const webviewMod = await import("@tauri-apps/api/webviewWindow").catch(() => null);
        const windowMod = await import("@tauri-apps/api/window").catch(() => null);
        const eventMod = await import("@tauri-apps/api/event").catch(() => null);

        const handle = (payload: { type: string; paths?: string[]; position?: { x: number; y: number } }): void => {
          // Only handle drops when this composer is actually visible.
          if (!isComposerVisible()) {
            if (payload.type === "leave" || payload.type === "drop") onDragOverChange?.(false);
            return;
          }
          const type = payload.type;
          if (type === "enter" || type === "over") {
            onDragOverChange?.(true);
          } else if (type === "leave") {
            onDragOverChange?.(false);
          } else if (type === "drop") {
            onDragOverChange?.(false);
            const paths = payload.paths ?? [];
            if (paths.length > 0) onPaths(paths);
          }
        };

        if (webviewMod?.getCurrentWebviewWindow) {
          const win = webviewMod.getCurrentWebviewWindow();
          // `onDragDropEvent` is available on both webview and window in Tauri 2.
          const maybeUnlisten = await win.onDragDropEvent((event) => {
            const payload = (event as unknown as { payload: { type: string; paths: string[] } }).payload;
            handle(payload);
          });
          if (!cancelled) unlisten = maybeUnlisten;
          return;
        }

        if (windowMod?.getCurrentWindow) {
          const win = windowMod.getCurrentWindow();
          const maybeUnlisten = await (win as unknown as { onDragDropEvent: (cb: (e: unknown) => void) => Promise<() => void> }).onDragDropEvent((event: unknown) => {
            const payload = (event as unknown as { payload: { type: string; paths: string[] } }).payload;
            handle(payload);
          });
          if (!cancelled) unlisten = maybeUnlisten;
          return;
        }

        if (eventMod?.listen) {
          // Fallback: listen to low-level `tauri://` events.
          const unlistenDrop = await eventMod.listen<{ paths: string[] }>("tauri://drag-drop", (event) => {
            handle({ type: "drop", paths: event.payload.paths });
          });
          const unlistenOver = await eventMod.listen("tauri://drag-over", () => handle({ type: "over", paths: [] }));
          const unlistenEnter = await eventMod.listen("tauri://drag-enter", () => handle({ type: "enter", paths: [] }));
          const unlistenLeave = await eventMod.listen("tauri://drag-leave", () => handle({ type: "leave", paths: [] }));
          if (!cancelled) {
            unlisten = () => {
              unlistenDrop();
              unlistenOver();
              unlistenEnter();
              unlistenLeave();
            };
          } else {
            unlistenDrop();
            unlistenOver();
            unlistenEnter();
            unlistenLeave();
          }
        }
      } catch {
        // No Tauri, or API not available in this webview - DOM handlers will handle it.
      }
    };

    void attach();

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [onPaths, onDragOverChange]);
}
