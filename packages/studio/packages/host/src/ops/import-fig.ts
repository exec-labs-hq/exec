import { buildFigmaClipboardHTML } from "@exec-studio/core/clipboard";
import { parseFigFile } from "@exec-studio/core/io";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { CLIPBOARD_BYTES, CLIPBOARD_CHANGED_NODES } from "./clipboard-limits";

/**
 * Reads a Figma `.fig` archive into the scene clipboard HTML that `clipboard.prepare` already
 * adopts. Import therefore shares paste's admission, image verification, limits and undo step
 * instead of growing a second way to write layers into a canvas. Every layer on every page is
 * carried over, so nothing in the file is silently dropped; this op never touches the canvas.
 */
export async function importFig(
  session: ProjectSession,
  args: { fig: string },
) {
  const bytes = Buffer.from(args.fig, "base64");
  const invalid = () =>
    new HostError("invalid_arguments", "This isn't a Figma file Exec can open.");
  if (!bytes.length) throw invalid();
  let graph;
  try {
    graph = await parseFigFile(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
      { populate: "all" },
    );
  } catch {
    throw invalid();
  }
  session.assertLive();
  const roots = graph
    .getPages()
    .flatMap((page) => graph.getChildren(page.id));
  if (!roots.length)
    throw new HostError("invalid_arguments", "This Figma file has no layers.");
  let count = 0;
  const stack = roots.map((node) => node.id);
  while (stack.length) {
    const node = graph.getNode(stack.pop()!);
    if (!node) continue;
    if (++count > CLIPBOARD_CHANGED_NODES)
      throw new HostError("too_large", "This Figma file is too large to import.");
    stack.push(...node.childIds);
  }
  const html = await buildFigmaClipboardHTML(roots, graph);
  session.assertLive();
  if (!html || html.length > CLIPBOARD_BYTES)
    throw new HostError("too_large", "This Figma file is too large to import.");
  return { html };
}
