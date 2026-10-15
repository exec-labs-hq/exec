import type { ProjectSession } from "../session";
import { readStateVector, encodeStateUpdate } from "../state-vector";

export function personUndo(
  session: ProjectSession,
  clientId: string,
  redo: boolean,
  stateVector?: string,
) {
  const vector = readStateVector(stateVector);
  const origin = session.person(clientId);
  const manager = session.history.forActor(origin.actor, { clientId });
  manager.stopCapturing();
  const item = redo ? manager.redo() : manager.undo();
  manager.stopCapturing();
  return {
    history: session.personHistory.state(clientId),
    update: encodeStateUpdate(session.project.doc, vector),
    ...(item ? { label: String(item.meta.get("label") ?? "Edit canvas") } : {}),
  };
}
