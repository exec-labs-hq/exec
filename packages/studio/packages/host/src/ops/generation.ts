import { fitEnclosingGroups } from "@exec-studio/scene-graph";
import type { Origin } from "@exec-studio/sync";
import type { GenerationRequest } from "../schema";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { NEW_GROUP, planPlacement } from "./placement";
import { captureNodes, trackNodes } from "../run-changes";
import { GENERATED_CARD_RADIUS } from "./generation-audio";
import { beginTimelineAudio, isGeneratedAudio } from "./generation-timeline-audio";
import { beginTranscribeGeneration } from "./generation-transcribe";
import { generationChanged, plugin, rememberGeneration } from "./generation-state";
import { assertCapacity, newRecord, resolveRefs } from "./generation-record";
export {
  cancelGeneration,
  completeGeneration,
  failGeneration,
  undoRun,
} from "./generation-settle";
export function beginGeneration(
  session: ProjectSession,
  generationId: string,
  request: GenerationRequest,
  origin: Origin,
) {
  if (request.kind === "transcribe") {
    return beginTranscribeGeneration(session, generationId, request, origin);
  }
  assertCapacity(session, generationId);
  if (isGeneratedAudio(request)) {
    return beginTimelineAudio(session, generationId, request, origin);
  }
  const graph = session.editor.graph;
  const refs = resolveRefs(session, request);
  // The whole placement resolves (and every refusal is raised) before any document mutation.
  const plan = planPlacement(session, origin, request);
  // Validate resolved geometry before history or document mutation, including parent offsets.
  for (const item of plan.items) {
    const parent = item.parentId === NEW_GROUP ? plan.group : graph.getAbsolutePosition(item.parentId);
    const x = (parent?.x ?? NaN) + item.x;
    const y = (parent?.y ?? NaN) + item.y;
    if (![item.x, item.y, item.width, item.height, x, y,
      item.x + item.width, item.y + item.height,
      x + item.width, y + item.height].every(Number.isFinite)
      || item.width <= 0 || item.height <= 0) {
      throw new HostError("invalid_arguments", "Canvas placement bounds are invalid.");
    }
  }
  const target = plan.target ? graph.getNode(plan.target) : undefined;
  const placeholders: string[] = [];
  const filled: { id: string; name: string; type: string }[] = [];
  let groupId = request.group;
  let createdGroup: string | undefined;
  const before = captureNodes(session, target ? [target.id] : []);
  const apply = () =>
    session.binding.transact(origin, () => {
    if (plan.group) {
      createdGroup = graph.createNode("GROUP", plan.pageId, plan.group).id;
      groupId = createdGroup;
    }
    for (const item of plan.items) {
      const existing = item.existing ? graph.getNode(item.existing) : undefined;
      if (existing) {
        graph.updateNode(existing.id, {
          pluginData: [
            ...existing.pluginData.filter((entry) => entry.pluginId !== "studio"),
            ...plugin(generationId, "pending"),
          ],
        });
        placeholders.push(existing.id);
        filled.push({ id: existing.id, name: existing.name, type: existing.type });
        continue;
      }
      const node = graph.createNode(
        "RECTANGLE",
        item.parentId === NEW_GROUP ? (createdGroup as string) : item.parentId,
        {
          name: `${item.name} · generating`,
          width: item.width,
          height: item.height,
          x: item.x,
          y: item.y,
          cornerRadius: GENERATED_CARD_RADIUS,
          fills: [],
          pluginData: plugin(generationId, "pending"),
        },
      );
      placeholders.push(node.id);
      filled.push({ id: node.id, name: node.name, type: node.type });
    }
    // A created GROUP starts at a default size; fit it to the images it now holds.
    if (createdGroup) fitEnclosingGroups(graph, [createdGroup]);
    const record = newRecord(session, generationId, origin, request, refs, {
      mode: plan.mode,
      ...(plan.target ? { target: plan.target } : {}),
      ...(groupId ? { group: groupId } : {}),
      placeholders,
    });
    session.project.generations.set(generationId, record);
    });
  // A person's begin is exactly one undo step: explicit boundaries, no capture timing.
  if (origin.clientId) session.personHistory.boundary(origin.clientId, apply);
  else apply();
  const savedRecord = session.project.generations.get(generationId)!;
  rememberGeneration(session, generationId, savedRecord);
  generationChanged(session, generationId, savedRecord);
  for (const id of [...placeholders, ...(createdGroup ? [createdGroup] : [])])
    if (!before.has(id)) before.set(id, undefined);
  trackNodes(session, origin, before);
  return { placeholders, refs, filled };
}
