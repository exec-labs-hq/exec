/**
 * The Loops destination: index, configuration, and one Loop's detail.
 *
 * Every action a person can take on a Loop is issued from here, so the pages
 * below stay presentational and there is one place that knows how a failure is
 * reported. Nothing here decides whether a Run may start: it asks, and shows the
 * answer the computer gave.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Button } from "@astryxdesign/core/Button";
import { Markdown } from "@astryxdesign/core/Markdown";
import { Modal } from "../modals/Modal.js";
import * as ipc from "../../shared/ipc.js";
import type { LoopRun, LoopView, ReportRead } from "../../shared/loop-types.js";
import type { Repository } from "../workspace-model.js";
import {
  LoopConfigurationDrawer,
  LoopConfigurationPage,
  draftFromLoop,
  emptyDraft,
  toDefinition,
  type LoopDraft,
} from "./LoopConfigurationPage.js";
import { LoopDetailPage, type LoopDetailTab } from "./LoopDetailPage.js";
import { LoopsPage } from "./LoopsPage.js";
import { LoopTemplatesPage } from "./LoopTemplatesPage.js";
import { DescribeLoopDialog } from "./DescribeLoopDialog.js";
import { describeLoop } from "./describe-loop.js";
import { templateById } from "./loop-templates.js";
import {
  LOOP_TEMPLATES_ROUTE,
  loopRoute,
  projectLoopsRoute,
  type LoopsRoute,
} from "./loops-route.js";
import { reasonText } from "./loop-ui.js";
import { useLoops } from "./useLoops.js";

export function LoopsRoot({
  route,
  projects,
  organizationId,
  draftObjective,
  draftProjectId,
  draftNotice,
  onNavigate,
  onOpenThread,
}: {
  route: LoopsRoute;
  projects: Repository[];
  /** The active workspace, for reading Loops that run on other people's Macs. */
  organizationId: string | null;
  /** Carried from Home, so the sentence a person typed there is the objective
   *  they see here rather than something they have to type twice. */
  draftObjective?: string;
  draftProjectId?: string;
  /** Something Home could not carry across, said once when the form opens. */
  draftNotice?: string;
  onNavigate: (route: string) => void;
  onOpenThread: (threadId: string) => void;
}): React.JSX.Element {
  const { loops, refresh } = useLoops();
  const [draft, setDraft] = useState<LoopDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reportRun, setReportRun] = useState<LoopRun | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<LoopView | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<LoopRun | null>(null);
  const [describing, setDescribing] = useState(false);

  const loop = useMemo(
    () =>
      route.kind === "loop"
        ? loops.find((candidate) => candidate.id === route.loopId) ?? null
        : null,
    [loops, route],
  );

  // Entering the form prepares its draft once. Rebuilding it on every render
  // would discard what the person is typing.
  //
  // A sentence carried from Home is read the same way the Describe dialog
  // reads one, so "every morning, check the dependencies" arrives as a
  // Scheduled draft from either door rather than only from one of them.
  useEffect(() => {
    if (route.kind === "new") {
      setDraft((current) => {
        if (current) return current;
        const base = emptyDraft(draftProjectId ?? projects[0]?.id ?? "");
        if (!draftObjective?.trim()) return base;
        const read = describeLoop(draftObjective);
        return {
          ...base,
          name: read.name,
          objective: read.objective,
          type: read.type,
          schedule: read.schedule
            ? { ...read.schedule, timezone: base.schedule.timezone }
            : base.schedule,
        };
      });
    } else if (route.kind !== "loop") {
      setDraft(null);
    }
  }, [route.kind, draftObjective, draftProjectId, projects]);

  // Anything Home could not bring with it is said here, where the person can
  // still act on it, rather than being dropped in silence.
  useEffect(() => {
    if (route.kind === "new" && draftNotice) setNotice(draftNotice);
  }, [route.kind, draftNotice]);

  // Moving to a different Loop abandons an edit in progress. Keeping the draft
  // would show one Loop's unsaved wording under another Loop's name, and saving
  // it would write it there.
  const routeLoopId = route.kind === "loop" ? route.loopId : null;
  useEffect(() => {
    setDraft(null);
  }, [routeLoopId]);

  const run = useCallback(
    async (work: () => Promise<void>, success?: string) => {
      setBusy(true);
      setError(null);
      try {
        await work();
        await refresh();
        if (success) setNotice(success);
      } catch (failure) {
        setError(errorText(failure));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const openRun = useCallback(
    async (target: LoopRun) => {
      try {
        const location = await ipc.loopRunLocation(target.id);
        if (location.threadId) {
          onOpenThread(location.threadId);
          return;
        }
        setError(
          "This Run has no workspace on this computer yet. Its report is still available.",
        );
      } catch (failure) {
        setError(errorText(failure));
      }
    },
    [onOpenThread],
  );

  /** The Project a new Loop should start in, whatever route asked for it. */
  const defaultProjectId = (): string =>
    (route.kind === "index" ? route.projectId : null) ?? projects[0]?.id ?? "";

  /**
   * Open the form on a draft.
   *
   * Every way of starting a Loop - blank, from a sentence, from a template -
   * ends here, so all three produce the same editable draft and none of them
   * can create anything without the person pressing Create.
   */
  const startDraft = (next: LoopDraft): void => {
    setDraft(next);
    onNavigate("loop-new");
  };

  const startFromTemplate = (templateId: string): void => {
    const template = templateById(templateId);
    if (!template) return;
    const base = emptyDraft(defaultProjectId());
    startDraft({
      ...base,
      name: template.name,
      objective: template.objective,
      type: template.type,
      maxRunSeconds: template.maxRunSeconds,
      schedule: template.schedule
        ? { ...template.schedule, timezone: base.schedule.timezone }
        : base.schedule,
    });
  };

  const startFromSentence = (sentence: string): void => {
    const read = describeLoop(sentence);
    const base = emptyDraft(defaultProjectId());
    setDescribing(false);
    startDraft({
      ...base,
      name: read.name,
      objective: read.objective,
      type: read.type,
      schedule: read.schedule
        ? { ...read.schedule, timezone: base.schedule.timezone }
        : base.schedule,
    });
  };

  if (route.kind === "templates") {
    return (
      <>
        <LoopTemplatesPage
          onUseTemplate={startFromTemplate}
          onBack={() => onNavigate("loops")}
        />
        <Notice text={notice ?? error} onDismiss={() => (setNotice(null), setError(null))} />
      </>
    );
  }

  if (route.kind === "index") {
    return (
      <>
        <LoopsPage
          projectId={route.projectId}
          organizationId={organizationId}
          onSelectProject={(selected) =>
            onNavigate(selected ? projectLoopsRoute(selected) : "loops")
          }
          onOpenLoop={(loopId) => onNavigate(loopRoute(loopId))}
          onCreateLoop={() => startDraft(emptyDraft(defaultProjectId()))}
          onDescribeLoop={() => setDescribing(true)}
          onOpenTemplates={() => onNavigate(LOOP_TEMPLATES_ROUTE)}
          onUseTemplate={startFromTemplate}
        />
        <DescribeLoopDialog
          open={describing}
          onClose={() => setDescribing(false)}
          onContinue={startFromSentence}
        />
        <Notice text={notice ?? error} onDismiss={() => (setNotice(null), setError(null))} />
      </>
    );
  }

  if (route.kind === "new") {
    const current = draft ?? emptyDraft(projects[0]?.id ?? "");
    return (
      <div className="relative h-full min-h-0 overflow-hidden">
        <div className="h-full" aria-hidden="true" inert>
          <LoopsPage
            projectId={null}
            organizationId={organizationId}
            onSelectProject={(selected) =>
              onNavigate(selected ? projectLoopsRoute(selected) : "loops")
            }
            onOpenLoop={(loopId) => onNavigate(loopRoute(loopId))}
            onCreateLoop={() => undefined}
            onDescribeLoop={() => undefined}
            onOpenTemplates={() => undefined}
            onUseTemplate={() => undefined}
          />
        </div>
        <LoopConfigurationDrawer
          heading="New Loop"
          submitLabel="Create Loop"
          draft={current}
          projects={projects}
          busy={busy}
          error={error}
          onChange={setDraft}
          onCancel={() => {
            setDraft(null);
            onNavigate("loops");
          }}
          onSubmit={() =>
            void run(async () => {
              const created = await ipc.loopCreate(toDefinition(current));
              setDraft(null);
              onNavigate(loopRoute(created.id));
            })
          }
        />
        <Notice text={notice ?? error} onDismiss={() => (setNotice(null), setError(null))} />
      </div>
    );
  }

  if (!loop) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6">
        <p className="text-[13px] text-foreground">This Loop is unavailable.</p>
        <Button
          label="Back to Loops"
          variant="secondary"
          size="sm"
          onClick={() => onNavigate("loops")}
        />
      </div>
    );
  }

  // Editing reuses the same form, so a person learns one screen.
  if (draft) {
    return (
      <LoopConfigurationPage
        heading="Edit Loop"
        submitLabel="Save changes"
        draft={draft}
        projects={projects}
        busy={busy}
        error={error}
        editing
        onChange={setDraft}
        onCancel={() => setDraft(null)}
        onSubmit={() =>
          void run(async () => {
            await ipc.loopUpdate(loop.id, loop.version, toDefinition(draft));
            setDraft(null);
          }, "Loop updated")
        }
      />
    );
  }

  return (
    <>
      <LoopDetailPage
        loop={loop}
        tab={route.tab as LoopDetailTab}
        busy={busy}
        onBack={() => onNavigate("loops")}
        onSelectTab={(tab) => onNavigate(loopRoute(loop.id, tab))}
        onEdit={() => setDraft(draftFromLoop(loop))}
        onRunNow={() =>
          void run(async () => {
            // A fresh request id per click, so a genuine second click starts a
            // second Run while a retried delivery of one click does not.
            const outcome = await ipc.loopRunStart(loop.id, crypto.randomUUID());
            if (!outcome.admitted && outcome.reasonCode) {
              setNotice(reasonText(outcome.reasonCode) ?? "This Loop is already running.");
            }
          })
        }
        onTogglePause={() =>
          void run(async () => {
            await ipc.loopUpdate(
              loop.id,
              loop.version,
              toDefinition(draftFromLoop(loop)),
              loop.state === "paused" ? "enabled" : "paused",
            );
          })
        }
        onDelete={() => setConfirmDelete(loop)}
        onOpenRun={(target) => void openRun(target)}
        onOpenReport={(target) => setReportRun(target)}
        onStopRun={(target) => setConfirmCancel(target)}
        onRetryRun={(target) =>
          void run(async () => {
            await ipc.loopRunRetry(target.id, target.version);
          }, "Run queued again")
        }
        onRetrySync={() =>
          void run(async () => {
            await ipc.loopSyncRetry("loop", loop.id);
          }, "Trying again")
        }
        onAcknowledgeRun={(target) =>
          void run(async () => {
            await ipc.loopAttentionAcknowledge(target.id);
          }, "Marked as seen")
        }
      />

      {reportRun && (
        <ReportDialog run={reportRun} onClose={() => setReportRun(null)} />
      )}

      {/* Both confirmations name exactly what survives, because the thing a
          person is afraid of losing is the work on disk, not the row. */}
      <AlertDialog
        isOpen={confirmDelete !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmDelete(null);
        }}
        title="Delete this Loop?"
        description="Existing Runs and local reports will be kept."
        actionLabel="Delete Loop"
        cancelLabel="Keep"
        actionVariant="destructive"
        onAction={() => {
          const target = confirmDelete;
          setConfirmDelete(null);
          if (!target) return;
          void run(async () => {
            await ipc.loopDelete(target.id, target.version);
            onNavigate("loops");
          }, "Loop deleted");
        }}
      />

      <AlertDialog
        isOpen={confirmCancel !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmCancel(null);
        }}
        title="Cancel this Run?"
        description="Its workspace and report will be kept."
        actionLabel="Cancel run"
        cancelLabel="Keep"
        actionVariant="destructive"
        onAction={() => {
          const target = confirmCancel;
          setConfirmCancel(null);
          if (!target) return;
          void run(async () => {
            await ipc.loopRunStop(target.id, target.version);
          }, "Run canceled");
        }}
      />

      <Notice text={notice ?? error} onDismiss={() => (setNotice(null), setError(null))} />
    </>
  );
}

/**
 * The report, rendered with the shared Markdown renderer.
 *
 * The file lives in the repository under `.exec/loops`, so there are three
 * honest answers and this shows whichever one is true. A report produced on
 * a teammate's computer is not missing: it is in the repository, and it arrives
 * with the next pull. Saying that is far more useful than an empty panel.
 */
function ReportDialog({
  run,
  onClose,
}: {
  run: LoopRun;
  onClose: () => void;
}): React.JSX.Element {
  const [read, setRead] = useState<ReportRead | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void ipc
      .loopRunReport(run.projectId, run.loopId, run.id)
      .then((result) => {
        if (live) setRead(result);
      })
      .catch((error: unknown) => {
        if (live) setFailure(errorText(error));
      });
    return () => {
      live = false;
    };
  }, [run.projectId, run.loopId, run.id]);

  return (
    <Modal open title={`${run.name} report`} onClose={onClose} width={680}>
      <div className="max-h-[60vh] overflow-auto text-[12.5px]">
        {failure ? (
          <p className="text-muted-foreground">{failure}</p>
        ) : read === null ? (
          <p className="text-muted-foreground">Loading…</p>
        ) : read.state === 'available' ? (
          <>
            <Markdown>{read.body}</Markdown>
            {/* Who else can read this, stated plainly. A report that exists
                only on this computer and one everybody already has look
                identical on screen, and only one of them is shared. */}
            <p className="mt-4 text-[11.5px] text-muted-foreground">
              {read.source === 'project'
                ? 'In this Project at .exec/loops, so everybody who pulls it can read it.'
                : 'On this computer only, on this Run’s own branch at .exec/loops. Merge that branch to share it with your team.'}
            </p>
          </>
        ) : read.state === 'too-large' ? (
          <div>
            <p className="text-foreground">This report is too large to show.</p>
            <p className="mt-1 text-[11.5px] text-muted-foreground">
              Something replaced the file at .exec/loops with one much larger
              than a report. Open it in the workspace to see what is there.
            </p>
          </div>
        ) : read.state === 'not-pulled' ? (
          <div>
            <p className="text-foreground">This report is not on this computer yet.</p>
            <p className="mt-1 text-[11.5px] text-muted-foreground">
              It was written on the computer that ran it and lives in this Project
              under .exec/loops. Pull the latest main branch, then open it again.
            </p>
          </div>
        ) : (
          <p className="text-muted-foreground">
            This Run did not get far enough to write a report.
          </p>
        )}
      </div>
    </Modal>
  );
}

/** One quiet line, dismissible, never a modal: none of these interrupt work. */
function Notice({
  text,
  onDismiss,
}: {
  text: string | null;
  onDismiss: () => void;
}): React.JSX.Element | null {
  if (!text) return null;
  return (
    <div className="pointer-events-auto absolute bottom-4 left-1/2 -translate-x-1/2 rounded-sm border border-border bg-background px-3 py-2 text-[11.5px] text-foreground shadow-panel">
      <span>{text}</span>
      <button
        type="button"
        className="ml-3 text-muted-foreground hover:text-foreground"
        onClick={onDismiss}
      >
        Dismiss
      </button>
    </div>
  );
}

function errorText(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return "That could not be completed. Try again.";
}
