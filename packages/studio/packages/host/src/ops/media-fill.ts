import { computeImageHash } from "@exec-studio/scene-graph";
import { mediaRelativePath } from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { assertPageEditable } from "../admission";
import { MAX_MEDIA_FILE_BYTES } from "../media-limits";
import { isOpen, placeholdersOf } from "./generation-state";
import { imageFill, mediaKindOf, pruneHostImageCache } from "./media";

const UNFILLABLE = new Set<string>([
  "CANVAS",
  "GROUP",
  "CONNECTOR",
  "TEXT",
  "LINE",
]);

function claimedByGeneration(session: ProjectSession, nodeId: string) {
  return [...session.project.generations.values()].some(
    (record) =>
      isOpen(record.get("state")) && placeholdersOf(record).includes(nodeId),
  );
}

export async function fillMedia(
  session: ProjectSession,
  args: {
    clientId: string;
    actor: string;
    nodeId: string;
    hash: string;
  },
) {
  const origin = session.person(args.clientId, args.actor);
  const record = session.project.media.get(args.hash);
  if (!record) throw new HostError("not_found", "Canvas image is missing.");
  if (mediaKindOf(record) !== "image")
    throw new HostError("invalid_arguments", "Only image media can be used as an image fill.");
  const bytes = await readBytes(
    session.dir,
    mediaRelativePath(args.hash, String(record.get("ext"))),
    MAX_MEDIA_FILE_BYTES,
  );
  if (
    !bytes ||
    bytes.length !== record.get("bytes") ||
    computeImageHash(bytes) !== args.hash
  )
    throw new HostError(
      "invalid_arguments",
      "Canvas image does not match its content.",
    );
  session.assertLive();
  const graph = session.editor.graph;
  const node = graph.getNode(args.nodeId);
  if (!node) throw new HostError("not_found", "Canvas node does not exist.");
  if (node.id === graph.rootId || UNFILLABLE.has(node.type))
    throw new HostError(
      "invalid_arguments",
      "This layer cannot use an image fill.",
    );
  if (graph.closest(node.id, (ancestor) => ancestor.locked))
    throw new HostError("busy", "Unlock this layer before adding an image fill.");
  if (claimedByGeneration(session, node.id))
    throw new HostError("busy", "This layer is already generating an image.");
  const page = graph.closest(node.id, (ancestor) => ancestor.type === "CANVAS");
  if (!page || !session.project.pages.toArray().includes(page.id))
    throw new HostError("invalid_arguments", "Canvas image target is invalid.");
  assertPageEditable(session, page.id);
  session.reservations.check(origin.actor, { page: page.id });
  graph.images.set(args.hash, bytes);
  session.personHistory.boundary(args.clientId, () =>
    session.binding.transact({ ...origin, label: "Add image fill" }, () =>
      session.editor.updateNode(node.id, {
        fills: [...node.fills, ...imageFill(args.hash)],
      }),
    ),
  );
  pruneHostImageCache(session, args.hash);
  return { nodeIds: [node.id] };
}
