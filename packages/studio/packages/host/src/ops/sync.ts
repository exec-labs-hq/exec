import * as Y from "yjs";
import { transact, createOrigin } from "@exec-studio/sync";
import { candidateUpdate } from "../document-validation";
import type { ProjectSession } from "../session";
import { admitCandidate } from "../admission";
import { HostError } from "../errors";
import { connectorPages, refreshSessionConnectors } from "./drawing/connectors";
export function pushSync(
  session: ProjectSession,
  clientId: string,
  update: string,
  raw: { actor: string; runId?: string; label: string },
) {
  const person = session.person(clientId, raw.actor);
  if (raw.runId)
    throw new HostError("invalid_arguments", "Canvas actor is invalid.");
  const bytes = new Uint8Array(Buffer.from(update, "base64"));
  const candidate = candidateUpdate(session.project, bytes, true);
  try {
    const changes = admitCandidate(session, candidate, person.actor);
    const connectorChanges = connectorPages(session, candidate, changes);
    const origin = createOrigin({ ...person, label: raw.label });
    session.personHistory.boundary(clientId, () =>
      session.withSyncEcho(origin, () =>
        transact(session.project, origin, () =>
          Y.applyUpdate(session.project.doc, bytes),
        ),
      ),
    );
    refreshSessionConnectors(session, connectorChanges);
    return { history: session.personHistory.state(clientId) };
  } finally {
    candidate.doc.destroy();
  }
}
