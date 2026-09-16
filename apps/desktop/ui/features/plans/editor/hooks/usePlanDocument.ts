/** Final Plan editor durable document ownership.
 * The one write path for `plan.md`.
 *
 * Every mutation of the plan document - typing, the toolbar, an agent append,
 * or applying a proposal - lands here and leaves through a
 * single digest-guarded `execWritePlan`. No other module in this surface may
 * call it, because two writers would mean two opinions about the saved row.
 *
 * There is no Save button. A plan that can be lost by clicking Back is a plan
 * people will not trust enough to write in, so the draft is durable by default.
 * The policy for that - when to write, and what a navigation must wait for -
 * lives in `plan-draft-writer.ts`; this hook binds it to React and SQLite.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { execReadPlan, execWritePlan } from '../../api/disk.js';
import type { PlanDetail } from '../../model/contracts.js';
import { planTemplate } from '../model/plan-identity.js';
import { createDraftWriter, type DraftWriter, type SettledDraft } from "./plan-draft-writer.js";
import { exceedsPlanBodyLimit } from '../model/plan-append.js';
import { errorMessage, type DraftState } from '../model/plan-status.js';

/**
 * Whether this document is safe to write to.
 *
 * `loading` is not a cosmetic state. Until the saved body and its digest have
 * been read, there is nothing to guard a write against and nothing to merge
 * into, so typing during that window would be overwritten the moment the read
 * lands. The editor is therefore read-only until `ready`.
 *
 * This is derived from which plan seed the draft actually came from, never
 * stored as a flag an effect updates.
 */
export type PlanDocumentPhase = "loading" | "ready" | "error";

/** The outcome of one seeding attempt, tagged with the seed it belongs to. */
type LoadOutcome =
  | { key: string; kind: "ready" }
  | { key: string; kind: "error"; message: string };

export interface PlanDocument {
  draft: string;
  phase: PlanDocumentPhase;
  /** Set when `phase` is `error`; the reason to show beside the retry. */
  loadError: string | null;
  /** Read the plan again after a failed load. */
  retryLoad: () => void;
  /** Record an edit. Arms the idle write; never writes synchronously. */
  setDraft: (next: string) => void;
  state: DraftState;
  /** True when the local draft differs from the confirmed revision. */
  contentDrift: boolean;
  /** Settle any pending write and return the exact saved body and digest. */
  flush: () => Promise<SettledDraft | null>;
  /**
   * Gate for anything that leaves this screen. Resolves false when the draft
   * could not be settled, in which case the caller must not proceed and the
   * typed text stays exactly as it is.
   */
  requestLeave: () => Promise<boolean>;
  /**
   * Replace the document from a trusted source such as an applied proposal.
   * The digest must be one the caller actually
   * read - the native writer treats null as create-only, so a blind overwrite
   * is not merely unsafe here, it is refused.
   */
  replace: (body: string, expectedDigest: string | null, onFailure: string) => Promise<boolean>;
  /**
   * Record that SQLite already holds `body` at `digest` without writing it.
   */
  adopt: (body: string, digest: string) => void;
  /** Record that a confirm published this draft, so drift is no longer true. */
  markConfirmed: () => void;
  digestRef: React.RefObject<string | null>;
}

export function usePlanDocument({
  planId,
  detail,
}: {
  planId: string;
  detail: PlanDetail | null;
}): PlanDocument {
  const [draft, setDraftState] = useState("");
  const [outcome, setOutcome] = useState<LoadOutcome | null>(null);
  // Bumped by an explicit retry so a failed load can be attempted again.
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [state, setState] = useState<DraftState>({ kind: "clean" });
  const [contentDrift, setContentDrift] = useState(false);
  // Mirrors the writer's digest so callers outside this hook can read it
  // without reaching through the writer's own closure.
  const digestRef = useRef<string | null>(null);
  /**
   * What the current draft was seeded from.
   */
  const seededRef = useRef<string | null>(null);
  const seedKey =
    detail === null
      ? null
      : `${detail.plan.id}::${loadAttempt}`;
  // A result for any other seed says nothing about this one, so it reads as
  // loading rather than as the previous seed's answer.
  const settled = outcome?.key === seedKey ? outcome : null;
  const phase: PlanDocumentPhase = settled === null ? "loading" : settled.kind;
  const loadError = settled?.kind === "error" ? settled.message : null;

  // Kept in refs so the writer is created once and never rebuilt mid-edit; a
  // rebuild would drop a pending debounce and with it a moment of typing.
  const planIdRef = useRef<string | null>(null);
  planIdRef.current = detail?.plan.id ?? null;
  const writableRef = useRef(false);
  writableRef.current = settled?.kind === "ready";

  const writerRef = useRef<DraftWriter | null>(null);
  if (!writerRef.current) {
    writerRef.current = createDraftWriter({
      write: async (body, expectedDigest) => {
        const currentPlanId = planIdRef.current;
        if (!currentPlanId) throw new Error("This plan isn't ready for editing yet.");
        // Reject locally so the person sees a precise recovery action.
        if (exceedsPlanBodyLimit(body)) {
          throw new Error("This plan is too long to save. Shorten it and try again.");
        }
        const result = await execWritePlan(currentPlanId, body, expectedDigest);
        digestRef.current = result.digest;
        setContentDrift(true);
        return result.digest;
      },
      onState: setState,
      onBody: setDraftState,
    });
  }
  const writer = writerRef.current;

  useEffect(() => () => writer.dispose(), [writer]);

  useEffect(() => {
    // `detail` arrives asynchronously, so it can still describe the previous
    // plan for a render or two after `planId` changes. Seeding from a mismatched
    // pair would point this writer at one plan's slug holding another plan's
    // body, so the two must agree before anything is read or written.
    if (!detail || !seedKey || detail.plan.id !== planId) return;
    if (seededRef.current === seedKey) return;
    // Claim the key before awaiting so a re-render cannot start a second read.
    seededRef.current = seedKey;
    let cancelled = false;
    void (async () => {
      const fallback = planTemplate(detail.plan.title, "");
      const initialBody = detail.confirmedPlanBody ?? fallback;
      try {
        const local = await execReadPlan(detail.plan.id);
        if (cancelled || seededRef.current !== seedKey) return;
        let body = local.body;
        let digest = local.digest;
        if (body === null || digest === null) {
          // The plan has no saved row yet. Create it here, through the same
          // create-only guarded write every other path uses, so the draft that
          // becomes editable is durably backed by SQLite.
          // Seeding the template as though it were already saved left the draft
          // clean with a null digest, so the first flush wrote nothing and
          // returned nothing - and Confirm and Brainstorm, which both flush
          // first, refused until the person happened to type something.
          body = initialBody;
          digest = (
            await execWritePlan(detail.plan.id, body, null)
          ).digest;
          if (cancelled || seededRef.current !== seedKey) return;
        }
        digestRef.current = digest;
        setDraftState(body);
        writer.seed(body, digest);
        // Only now is there a digest to guard a write against.
        setOutcome({ key: seedKey, kind: "ready" });
      } catch (error) {
        if (cancelled || seededRef.current !== seedKey) return;
        // Release the key so a later attempt can retry; leaving it claimed
        // would keep the surface writable against a digest we never read.
        seededRef.current = null;
        setOutcome({
          key: seedKey,
          kind: "error",
          message: errorMessage(error, "Couldn't load this plan."),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [detail, planId, seedKey, writer]);

  const setDraft = useCallback(
    (next: string) => {
      // A document that is not writable must not even record the edit: showing
      // text that no write path will ever persist is how typing disappears.
      if (!writableRef.current) return;
      setDraftState(next);
      writer.edit(next);
    },
    [writer],
  );

  const adopt = useCallback(
    (body: string, digest: string) => {
      digestRef.current = digest;
      setDraftState(body);
      setContentDrift(true);
      writer.seed(body, digest);
    },
    [writer],
  );

  return {
    draft,
    phase,
    loadError,
    retryLoad: useCallback(() => setLoadAttempt((n) => n + 1), []),
    setDraft,
    state,
    contentDrift,
    flush: writer.flush,
    requestLeave: writer.requestLeave,
    replace: writer.replace,
    adopt,
    markConfirmed: useCallback(() => setContentDrift(false), []),
    digestRef,
  };
}
