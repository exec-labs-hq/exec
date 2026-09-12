/**
 * The Loops index.
 *
 * Two pages in one, because a person arrives here for two different reasons.
 *
 * With no Loops, the question is "what is this and how do I start", so the page
 * answers with the three ways to begin and a shelf of templates. It never says
 * "No Loops yet": that tells somebody the one thing they already know and none
 * of the things they need.
 *
 * With Loops, the question is "which one, and does it need me", so the page is
 * a table: trigger, name, last Run, next Run. One row per Loop, one line per
 * fact, no cards.
 *
 * The three ways to begin are visible as cards, so nobody has to open a menu to
 * discover the difference between describing, configuring, and adapting.
 */
import { useMemo, useState } from "react";
import { Icon } from "@astryxdesign/core/Icon";
import { Selector } from "@astryxdesign/core/Selector";
import { LoadingIndicator } from "../../shared/LoadingIndicator.js";
import { LoopsGridSkeleton } from "../../shared/skeletons/index.js";
import {
  ChevronRightGlyph,
  DescribeGlyph,
  EditGlyph,
  TemplateGlyph,
} from "../../shared/icons.js";
import type { LoopDisplayState, LoopType, LoopView } from "../../shared/loop-types.js";
import { loopDisplayState } from "../../shared/loop-types.js";
import { TeamLoops } from "./TeamLoops.js";
import {
  TemplateCard,
  TemplateCategoryChips,
} from "./LoopTemplatesPage.js";
import {
  templatesIn,
  type TemplateCategory,
} from "./loop-templates.js";
import { useLoops, useLoopHealth } from "./useLoops.js";
import {
  COLUMN,
  CardGrid,
  Divider,
  Dot,
  LoopsHeader,
  LoopsScreen,
  Pill,
  PillGroup,
  SearchField,
  SectionHeading,
  StartCard,
  StatePill,
  Toolbar,
} from "./loop-surfaces.js";
import {
  TRIGGERS,
  latestRunLine,
  loopStateMeta,
  nextOrLatest,
  triggerMeta,
  triggerSummary,
} from "./loop-ui.js";

type StateFilter = "all" | LoopDisplayState;
type TypeFilter = "all" | LoopType;

const STATE_FILTERS: Array<{ id: StateFilter; label: string }> = [
  { id: "all", label: "All states" },
  { id: "active", label: "Active" },
  { id: "needs-attention", label: "Needs attention" },
  { id: "paused", label: "Paused" },
];

export function LoopsPage({
  projectId,
  organizationId,
  onOpenLoop,
  onCreateLoop,
  onDescribeLoop,
  onOpenTemplates,
  onUseTemplate,
  onSelectProject,
}: {
  organizationId: string | null;
  /** When set, the index shows one Project's Loops and says so. */
  projectId: string | null;
  onOpenLoop: (loopId: string) => void;
  onCreateLoop: () => void;
  onDescribeLoop: () => void;
  onOpenTemplates: () => void;
  onUseTemplate: (templateId: string) => void;
  /** The Project scope moved here from the sidebar, so the scoped view stays
   *  reachable from the destination that owns it. */
  onSelectProject: (projectId: string | null) => void;
}): React.JSX.Element {
  const { loops: allLoops, status } = useLoops();
  const loops = useMemo(
    () => (projectId ? allLoops.filter((loop) => loop.projectId === projectId) : allLoops),
    [allLoops, projectId],
  );
  const [query, setQuery] = useState("");
  const [state, setState] = useState<StateFilter>("all");
  const [type, setType] = useState<TypeFilter>("all");
  // Two scopes, not one merged list. What this computer runs is actionable;
  // what a teammate's computer runs is not, and a list that mixed them would
  // offer buttons that work on half its rows.
  const [scope, setScope] = useState<"mine" | "team">("mine");

  // Named from the Loops themselves, so the filter can only ever offer a
  // Project that actually has one and never a stale empty scope.
  const projects = useMemo(() => {
    const named = new Map<string, string>();
    for (const loop of allLoops) named.set(loop.projectId, loop.projectName);
    return [...named]
      .map(([id, name]) => ({ value: id, label: name }))
      .sort((left, right) => left.label.localeCompare(right.label));
  }, [allLoops]);

  const stateCounts = useMemo(() => {
    const tally: Record<StateFilter, number> = {
      all: loops.length,
      active: 0,
      "needs-attention": 0,
      paused: 0,
    };
    for (const loop of loops) tally[loopDisplayState(loop)] += 1;
    return tally;
  }, [loops]);

  const typeCounts = useMemo(() => {
    const tally = { goal: 0, scheduled: 0 };
    for (const loop of loops) tally[loop.type] += 1;
    return tally;
  }, [loops]);

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return loops.filter((loop) => {
      if (state !== "all" && loopDisplayState(loop) !== state) return false;
      if (type !== "all" && loop.type !== type) return false;
      if (!term) return true;
      return (
        loop.name.toLowerCase().includes(term) ||
        loop.projectName.toLowerCase().includes(term) ||
        loop.objective.toLowerCase().includes(term)
      );
    });
  }, [loops, state, type, query]);

  if (status === "loading" && allLoops.length === 0) {
    return (
      <LoopsScreen>
        <div className={`${COLUMN} flex min-h-full flex-1 flex-col`}>
          <LoopsHeader
            title="Loops"
            subtitle="Bounded work Exec runs for a Project, on request or on a schedule."
          />
          <LoopsGridSkeleton />
        </div>
      </LoopsScreen>
    );
  }

  return (
    <LoopsScreen>
      <div className={`${COLUMN} flex min-h-full flex-1 flex-col`}>
        <LoopsHeader
          title="Loops"
          subtitle="Bounded work Exec runs for a Project, on request or on a schedule."
        />

        <SchedulerHealthNote />

        <Toolbar>
          <PillGroup label="Loop scope">
            <Pill
              label="Mine"
              count={allLoops.length}
              selected={scope === "mine"}
              onSelect={() => setScope("mine")}
            />
            <Pill label="Team" selected={scope === "team"} onSelect={() => setScope("team")} />
          </PillGroup>

          <div className="ml-auto flex items-center gap-2">
            {scope === "mine" && loops.length > 0 && (
              <>
                <SearchField
                  label="Search Loops"
                  placeholder="Search"
                  value={query}
                  onChange={setQuery}
                />
                {projects.length > 1 && (
                  <div className="quiet-selector w-[160px]">
                    <Selector
                      label="Filter by Project"
                      isLabelHidden
                      size="sm"
                      value={projectId ?? "all"}
                      onChange={(value) =>
                        onSelectProject(value === "all" ? null : value)
                      }
                      options={[{ value: "all", label: "All Projects" }, ...projects]}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        </Toolbar>

        {scope === "team" ? (
          <TeamLoops
            organizationId={organizationId}
            localLoopIds={new Set(allLoops.map((loop) => loop.id))}
          />
        ) : loops.length === 0 ? (
          <StartHere
            onCreateLoop={onCreateLoop}
            onDescribeLoop={onDescribeLoop}
            onOpenTemplates={onOpenTemplates}
            onUseTemplate={onUseTemplate}
          />
        ) : (
          <>
            <StartCards
              onCreateLoop={onCreateLoop}
              onDescribeLoop={onDescribeLoop}
              onOpenTemplates={onOpenTemplates}
            />
            {/* Trigger first, because it is the division a person thinks in:
                a Loop that waits for them and a Loop that keeps its own clock
                are different tools with the same shape. */}
            <div className="mb-3 mt-7 flex flex-wrap items-center gap-x-3 gap-y-2">
              <PillGroup label="Filter by trigger">
                <Pill
                  label="All triggers"
                  count={loops.length}
                  selected={type === "all"}
                  onSelect={() => setType("all")}
                />
                {TRIGGERS.filter((trigger) => !trigger.unavailable).map((trigger) => (
                  <Pill
                    key={trigger.id}
                    glyph={trigger.glyph}
                    label={trigger.label}
                    count={typeCounts[trigger.id as LoopType]}
                    selected={type === trigger.id}
                    onSelect={() => setType(trigger.id as LoopType)}
                  />
                ))}
              </PillGroup>
              <Divider />
              <PillGroup label="Filter by state">
                {STATE_FILTERS.map((option) => (
                  <Pill
                    key={option.id}
                    label={option.label}
                    count={stateCounts[option.id]}
                    selected={state === option.id}
                    onSelect={() => setState(option.id)}
                  />
                ))}
              </PillGroup>
            </div>

            <LoopTable loops={visible} onOpenLoop={onOpenLoop} />
          </>
        )}
      </div>
    </LoopsScreen>
  );
}

/**
 * The page somebody sees before they have made anything.
 *
 * Three ways in, then real templates. The templates are the honest part: they
 * are objectives Exec can actually pursue in one bounded Run of a repository
 * that is already on disk, not integrations nobody has connected.
 */
function StartHere({
  onCreateLoop,
  onDescribeLoop,
  onOpenTemplates,
  onUseTemplate,
}: {
  onCreateLoop: () => void;
  onDescribeLoop: () => void;
  onOpenTemplates: () => void;
  onUseTemplate: (templateId: string) => void;
}): React.JSX.Element {
  const [category, setCategory] = useState<TemplateCategory | "all">("all");
  const visibleTemplates = templatesIn(category);

  return (
    <>
      <StartCards
        onCreateLoop={onCreateLoop}
        onDescribeLoop={onDescribeLoop}
        onOpenTemplates={onOpenTemplates}
      />

      <div className="mt-7">
        <SectionHeading title="Templates">
          <button
            type="button"
            className="rounded-sm px-1 text-[12.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
            onClick={onOpenTemplates}
          >
            Browse all
          </button>
        </SectionHeading>
        <div className="mb-3 overflow-x-auto pb-0.5">
          <TemplateCategoryChips category={category} onChange={setCategory} />
        </div>
        <CardGrid>
          {visibleTemplates.map((template) => (
            <TemplateCard
              key={template.id}
              template={template}
              onSelect={() => onUseTemplate(template.id)}
            />
          ))}
        </CardGrid>
      </div>

    </>
  );
}

function StartCards({
  onCreateLoop,
  onDescribeLoop,
  onOpenTemplates,
}: {
  onCreateLoop: () => void;
  onDescribeLoop: () => void;
  onOpenTemplates: () => void;
}): React.JSX.Element {
  return (
    <CardGrid>
      <StartCard
        accent
        glyph={DescribeGlyph}
        title="Describe it"
        description="Describe the outcome. Exec prepares the Loop for you."
        onSelect={onDescribeLoop}
      />
      <StartCard
        glyph={EditGlyph}
        title="Create manually"
        description="Choose the objective, trigger, schedule, and limits."
        onSelect={onCreateLoop}
      />
      <StartCard
        glyph={TemplateGlyph}
        title="Start from a template"
        description="Pick a proven starting point and make it yours."
        onSelect={onOpenTemplates}
      />
    </CardGrid>
  );
}

/**
 * Every Loop, as rows.
 *
 * The trigger owns the left edge, because it is what a person is scanning for.
 * The row is one click target with no competing action inside it; where a row
 * does carry actions, as in the Runs list, the row itself is inert.
 */
function LoopTable({
  loops,
  onOpenLoop,
}: {
  loops: LoopView[];
  onOpenLoop: (loopId: string) => void;
}): React.JSX.Element {
  return (
    <div className="overflow-hidden rounded-card border border-border">
      <div className="flex items-center gap-3 border-b border-border bg-card/40 px-3.5 py-1.5 text-[10px] uppercase tracking-[0.05em] text-muted-foreground">
        <span className="min-w-0 flex-1">Loop</span>
        <span className="hidden w-[168px] shrink-0 md:block">Trigger</span>
        <span className="hidden w-[152px] shrink-0 lg:block">Latest Run</span>
        <span className="w-[176px] shrink-0 text-right">Next Run</span>
        <span className="w-4 shrink-0" aria-hidden="true" />
      </div>
      <ul>
        {loops.map((loop) => (
          <LoopRow key={loop.id} loop={loop} onOpen={onOpenLoop} />
        ))}
      </ul>
      {loops.length === 0 && (
        <p className="px-4 py-8 text-center text-[12.5px] text-muted-foreground">
          No Loop matches these filters.
        </p>
      )}
    </div>
  );
}

function LoopRow({
  loop,
  onOpen,
}: {
  loop: LoopView;
  onOpen: (loopId: string) => void;
}): React.JSX.Element {
  const state = loopStateMeta(loopDisplayState(loop));
  const trigger = triggerMeta(loop.type);

  return (
    <li>
      <button
        type="button"
        aria-label={`${loop.name}, ${trigger.label}, ${state.label}`}
        className="group flex w-full items-center gap-3 border-b border-border px-3.5 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) last:border-b-0 hover:bg-muted focus-visible:bg-muted"
        onClick={() => onOpen(loop.id)}
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground">
          <Icon icon={trigger.glyph} size="xsm" color="inherit" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[13px] text-foreground">{loop.name}</span>
            <StatePill variant={state.variant} label={state.label} quiet />
          </span>
          <span className="mt-0.5 flex min-w-0 items-center text-[11.5px] text-muted-foreground">
            <span className="truncate">{loop.projectName}</span>
            <span className="md:hidden">
              <Dot />
            </span>
            <span className="truncate md:hidden">{triggerSummary(loop)}</span>
          </span>
        </span>
        <span className="hidden w-[168px] shrink-0 md:block">
          <span className="block truncate text-[12.5px] text-foreground">
            {trigger.label}
          </span>
          <span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">
            {triggerSummary(loop)}
          </span>
        </span>
        <span className="hidden w-[152px] shrink-0 truncate text-[12.5px] text-muted-foreground lg:block">
          {latestRunLine(loop)}
        </span>
        <span className="w-[176px] shrink-0 truncate text-right text-[12.5px] text-muted-foreground">
          {nextOrLatest(loop)}
        </span>
        <span className="flex w-4 shrink-0 justify-end text-muted-foreground opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </button>
    </li>
  );
}

/**
 * One quiet line when the background work behind Loops is not keeping up.
 *
 * Scheduling, preparing, and publishing all happen where nobody is watching,
 * and a scheduler that has been failing every pass since last night looks
 * exactly like a morning with nothing due. It says nothing at all while
 * everything is healthy: a permanent status line is one people stop reading.
 */
function SchedulerHealthNote(): React.JSX.Element | null {
  const trouble = useLoopHealth();
  if (!trouble) return null;
  return (
    <p className="mb-3 text-[11.5px] text-muted-foreground" role="status">
      {trouble}
    </p>
  );
}
