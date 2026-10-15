import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import type { StudioProjectView } from "../model/project-view.js";
import { inertProjectView } from "./inert-view.js";
import type { StudioSession } from "./project-session.js";
import { CLOSING_COPY } from "./workspace-draft.js";
import { useStudioWorkspace, type StudioWorkspaceOwner } from "./workspace-context.js";

interface Admission {
  owner: StudioWorkspaceOwner;
  projectId: string;
  threadId: string;
  session: StudioSession | null;
  refusal: string | null;
}
const noSubscription = () => () => {};

/**
 * Admission happens in an effect after the owner is ready and after the provider's
 * lifecycle effects; render only reads. A session is returned only for the exact
 * owner, project and thread of this render, and an inert view stands in until then.
 */
export function useStudioSession(tab: CanvasWorkspaceTab): {
  view: StudioProjectView;
  session: StudioSession | null;
  refusal: string | null;
} {
  const owner = useStudioWorkspace();
  // Reactive lifetime: a primitive selected from the owner's existing store.
  const lifetimeKey = useSyncExternalStore(
    owner.subscribe,
    () => owner.getSnapshot().lifetimeKey,
  );
  // A save retargets the tab and asks every pane on this project to admit it again.
  const reopened = useSyncExternalStore(owner.subscribe, () => owner.reopenCount(tab.projectId));
  const latest = useRef(tab);
  latest.current = tab;
  const [attempt, setAttempt] = useState(0);
  const [admission, setAdmission] = useState<Admission | null>(null);

  useEffect(() => {
    let stale = false;
    const requested = latest.current;
    const identity = { owner, projectId: requested.projectId, threadId: requested.threadId };
    // ensureReady waits for the provider lifecycle (a child effect runs first); a failed registration is a pane refusal, no entry, no native call.
    void owner.ensureReady()
      .then(async () => {
        if (stale) return;
        const result = owner.admit(requested);
        if (typeof result === "string") {
          setAdmission({ ...identity, session: null, refusal: result });
          return;
        }
        setAdmission({ ...identity, session: result, refusal: null });
        await result.start();
      }, () => {
        if (!stale) setAdmission({ ...identity, session: null, refusal: "Canvas is unavailable right now. Try again." });
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [owner, lifetimeKey, tab.projectId, tab.threadId, tab.slug, tab.draft, reopened, attempt]);

  const matched =
    admission &&
    admission.owner === owner &&
    admission.projectId === tab.projectId &&
    admission.threadId === tab.threadId
      ? admission
      : null;
  // `lookup` is the only authority for a session: a cleanup, closed or retired entry is never returned,
  // and an admitted-then-lost session turns into scoped refusal copy, not a stale view.
  const session = owner.lookup(tab);
  const lost = !session && matched?.session
    ? (owner.refusal(tab.projectId)
      ?? (owner.isClosing(tab.projectId) ? CLOSING_COPY : "This canvas is not available. Try opening it again."))
    : null;
  const refusal = session ? null : (matched?.refusal ?? lost);
  const retryAdmission = useCallback(async () => {
    setAttempt((value) => value + 1);
  }, []);
  const inert = useMemo(
    () => inertProjectView(refusal ? "failed" : "loading", retryAdmission),
    [refusal, retryAdmission],
  );
  const view = useSyncExternalStore(
    session ? session.subscribe : noSubscription,
    session ? session.getSnapshot : () => inert,
  );
  return { view, session, refusal };
}
