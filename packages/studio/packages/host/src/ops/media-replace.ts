import { computeImageHash } from "@exec-studio/scene-graph";
import { mediaRelativePath } from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { assertPageEditable } from "../admission";
import { MAX_MEDIA_FILE_BYTES } from "../media-limits";
import { isOpen, placeholdersOf } from "./generation-state";
import { mediaKindOf, pruneHostImageCache } from "./media";

function claimedByGeneration(session: ProjectSession, nodeId: string) {
  return [...session.project.generations.values()].some(
    (record) =>
      isOpen(record.get("state")) && placeholdersOf(record).includes(nodeId),
  );
}

export async function replaceMedia(
  session: ProjectSession,
  args: {
    clientId: string;
    actor: string;
    nodeId: string;
    fillIndex: number;
    expectedHash: string;
    hash: string;
  },
) {
  const origin = session.person(args.clientId, args.actor);
  const record = session.project.media.get(args.hash);
  if (!record) throw new HostError("not_found", "Canvas image is missing.");
  if (mediaKindOf(record) !== "image")
    throw new HostError("invalid_arguments", "Only image media can replace an image fill.");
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
  if (graph.closest(node.id, (ancestor) => ancestor.locked))
    throw new HostError(
      "busy",
      "Unlock this layer before replacing its image.",
    );
  if (claimedByGeneration(session, node.id))
    throw new HostError("busy", "This layer is already generating an image.");
  const fill = node.fills[args.fillIndex];
  if (!fill || fill.type !== "IMAGE" || fill.imageHash !== args.expectedHash)
    throw new HostError(
      "conflict",
      "The selected image changed. Choose it again.",
    );
  const page = graph.closest(node.id, (ancestor) => ancestor.type === "CANVAS");
  if (!page || !session.project.pages.toArray().includes(page.id))
    throw new HostError("invalid_arguments", "Canvas image target is invalid.");
  assertPageEditable(session, page.id);
  session.reservations.check(origin.actor, { page: page.id });
  graph.images.set(args.hash, bytes);
  session.personHistory.boundary(args.clientId, () =>
    session.binding.transact({ ...origin, label: "Replace image" }, () =>
      session.editor.updateNode(node.id, {
        fills: node.fills.map((item, index) =>
          index === args.fillIndex ? { ...item, imageHash: args.hash } : item,
        ),
      }),
    ),
  );
  pruneHostImageCache(session, args.hash);
  return { nodeIds: [node.id] };
}
