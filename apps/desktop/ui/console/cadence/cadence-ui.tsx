import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Selector } from "@astryxdesign/core/Selector";
import type { Repository } from "../workspace-model.js";

export function PageHeader({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <header className="flex min-h-[58px] shrink-0 items-center gap-4 border-b border-border px-5 py-2.5">
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[17px] font-semibold tracking-[-0.02em] text-foreground">
          {title}
        </h1>
        {subtitle && (
          <p className="mt-0.5 text-[11.5px] text-muted-foreground">
            {subtitle}
          </p>
        )}
      </div>
      {children && (
        <div className="flex shrink-0 items-center gap-2">{children}</div>
      )}
    </header>
  );
}
export function RepositorySelect({
  repositories,
  value,
  onChange,
}: {
  repositories: Repository[];
  value: string;
  onChange: (value: string) => void;
}): React.JSX.Element {
  return (
    <div className="quiet-selector">
      <Selector
        label="Filter by repository"
        isLabelHidden
        size="sm"
        value={value}
        onChange={onChange}
        options={[
          { value: "all", label: "All repositories" },
          ...repositories.map((repository) => ({
            value: repository.id,
            label: repository.name,
          })),
        ]}
      />
    </div>
  );
}
export function EmptyCadence({
  kind,
  onNew,
}: {
  kind: "kanban" | "artifacts";
  onNew: () => void;
}): React.JSX.Element {
  return (
    <div className="grid h-full place-items-center px-6">
      <EmptyState
        title={kind === "kanban" ? "No cadence tasks yet" : "No plans yet"}
        description={
          kind === "kanban"
            ? "Use cadence when work needs a concise plan, teammate review, and verification."
            : "A concise plan.md appears here for each cadence task."
        }
        actions={
          <Button
            label="Create cadence task"
            variant="primary"
            size="sm"
            onClick={onNew}
          />
        }
      />
    </div>
  );
}
