/**
 * Loops that belong to a teammate's computer.
 *
 * This is the read-only half of Loops. The organization's copy is a lagging
 * projection of what another person's machine decided, so this screen offers no
 * action at all: no Run now, no pause, no cancel. Exec cannot make another computer do
 * anything, and a button that pretended otherwise would be the worst kind of lie
 * a product can tell - one that looks like it worked.
 *
 * What it does say is when it last heard, so a reader can tell a Run that is
 * still going from a computer that went offline mid-Run.
 */
import { useCallback, useEffect, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import * as ipc from "../../shared/ipc.js";
import type { RunStatus } from "../../shared/loop-types.js";
import { LoadingIndicator } from "../../shared/LoadingIndicator.js";
import { ChevronRightGlyph } from "../../shared/icons.js";
import { Dot, Fact, StatePill } from "./loop-surfaces.js";
import { formatMoment, runStatusMeta, triggerLabel } from "./loop-ui.js";

/** The portable shape the API returns. Deliberately narrower than a local Loop:
 *  there is no schedule cursor, no capacity, and no path, because none of those
 *  are true anywhere except on the computer that owns it. */
interface TeamRun {
  id: string;
  loopId: string;
  triggerKind: "goal_initial" | "schedule" | "run_now";
  status: RunStatus;
  reasonCode?: string | null;
  scheduledFor?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  projectedAt: string;
}

interface TeamLoop {
  id: string;
  name: string;
  objective: string;
  type: "goal" | "scheduled";
  state: "enabled" | "paused";
  ownerUserId: string;
  projectName: string;
  maxRunSeconds: number;
  latestRun?: TeamRun | null;
}

export function TeamLoops({
  organizationId,
  localLoopIds,
}: {
  organizationId: string | null;
  /** Loops this computer owns. They are shown by the local index with real actions,
   *  so showing them here again as read-only rows would be two answers to one
   *  question. */
  localLoopIds: ReadonlySet<string>;
}): React.JSX.Element {
  const [loops, setLoops] = useState<TeamLoop[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<TeamLoop | null>(null);

  const load = useCallback(async () => {
    if (!organizationId) return;
    setFailed(false);
    try {
      const page = (await ipc.cloudLoopList(organizationId)) as { loops?: TeamLoop[] };
      setLoops(page.loops ?? []);
    } catch {
      setFailed(true);
    }
  }, [organizationId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!organizationId) {
    return (
      <TeamNotice
        title="No workspace selected."
        detail="Choose a workspace to see the Loops your team runs."
      />
    );
  }
  if (failed) {
    return (
      <TeamNotice
        title="Your team's Loops could not be loaded."
        detail="They live with your workspace, so this needs a connection."
        action={
          <Button label="Try again" variant="secondary" size="sm" onClick={() => void load()} />
        }
      />
    );
  }
  if (loops === null) {
    return (
      <div className="flex flex-1 items-center justify-center py-16">
        <LoadingIndicator label="Loading your team's Loops" />
      </div>
    );
  }

  const rows = loops.filter((loop) => !localLoopIds.has(loop.id));
  if (rows.length === 0) {
    return (
      <TeamNotice
        title="No Loops from your team yet."
        detail="Loops other people run appear here once their computer has published them."
      />
    );
  }

  if (selected) {
    return <TeamLoopDetail loop={selected} onBack={() => setSelected(null)} />;
  }

  return (
    <div className="overflow-hidden rounded-card border border-border">
      <ul>
        {rows.map((loop) => (
          <li key={loop.id}>
            <button
              type="button"
              aria-label={`${loop.name}, read only`}
              className="group flex w-full items-center gap-3 border-b border-border px-3.5 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) last:border-b-0 hover:bg-muted focus-visible:bg-muted"
              onClick={() => setSelected(loop)}
            >
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-[13px] text-foreground">{loop.name}</span>
                  {loop.latestRun && (
                    <StatePill {...runStatusMeta(loop.latestRun.status)} quiet />
                  )}
                </span>
                <span className="mt-0.5 flex min-w-0 items-center text-[11.5px] text-muted-foreground">
                  <span className="truncate">{loop.projectName}</span>
                  <Dot />
                  <span className="truncate">Runs on a teammate\u2019s computer</span>
                </span>
              </span>
              <span className="hidden shrink-0 text-[11.5px] text-muted-foreground sm:block">
                {loop.latestRun
                  ? `Last heard ${formatMoment(Date.parse(loop.latestRun.projectedAt))}`
                  : "No Runs yet"}
              </span>
              <span className="shrink-0 text-muted-foreground opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100">
                <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TeamLoopDetail({
  loop,
  onBack,
}: {
  loop: TeamLoop;
  onBack: () => void;
}): React.JSX.Element {
  return (
    <div>
      <div className="space-y-3">
        <div>
          <Button label="Back to team Loops" variant="secondary" size="sm" onClick={onBack} />
        </div>

        <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
          <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-foreground">
            {loop.name}
          </h2>
          <p className="mt-0.5 flex items-center text-[11.5px] text-muted-foreground">
            <span className="truncate">{loop.projectName}</span>
            <Dot />
            <span>Runs on a teammate\u2019s computer</span>
          </p>
          <p className="mt-3 whitespace-pre-wrap text-[12.5px] leading-relaxed text-foreground">
            {loop.objective}
          </p>
        </section>

        <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
          <p className="text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
            Latest Run
          </p>
          {loop.latestRun ? (
            <div className="mt-2 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Fact label="State">
                <StatePill {...runStatusMeta(loop.latestRun.status)} quiet />
              </Fact>
              <Fact label="Trigger">{triggerLabel(loop.latestRun.triggerKind)}</Fact>
              {/* Staleness stated plainly. Without it, a computer that went offline
                  mid-Run is indistinguishable from one still working. */}
              <Fact label="Last heard">
                {formatMoment(Date.parse(loop.latestRun.projectedAt))}
              </Fact>
            </div>
          ) : (
            <p className="mt-1.5 text-[12.5px] text-muted-foreground">No Runs yet.</p>
          )}
        </section>

        <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
          <p className="text-[12.5px] text-foreground">Reports live in the Project.</p>
          <p className="mt-1 text-[11.5px] text-muted-foreground">
            Each Run writes its report into this Project under .exec/loops. Pull
            the latest main branch to read them here.
          </p>
          <p className="mt-3 border-t border-border pt-3 text-[11.5px] text-muted-foreground">
            This Loop runs on a teammate&apos;s computer, so it cannot be
            started, paused, or canceled from here.
          </p>
        </section>
      </div>
    </div>
  );
}

/** A quiet notice inside the team scope, using the same measure as the rows. */
function TeamNotice({
  title,
  detail,
  action,
}: {
  title: string;
  detail: string;
  action?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-1 flex-col items-center justify-center rounded-card border border-border bg-card/40 px-3.5 py-8 text-center">
      <p className="text-[12.5px] text-foreground">{title}</p>
      <p className="mx-auto mt-1 max-w-[380px] text-[11.5px] leading-relaxed text-muted-foreground">
        {detail}
      </p>
      {action && <div className="mt-3 flex justify-center">{action}</div>}
    </div>
  );
}
