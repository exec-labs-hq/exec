import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Selector } from "@astryxdesign/core/Selector";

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
/** A read-only repository filter. Options are supplied by the caller so it can
 * be driven by the repositories actually present in the plan index. */
export function RepositorySelect({
  options,
  value,
  onChange,
}: {
  options: Array<{ id: string; name: string }>;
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
          ...options.map((option) => ({ value: option.id, label: option.name })),
        ]}
      />
    </div>
  );
}

/** A quiet, read-only empty state for the cadence library surfaces. These views
 * never create work, so they carry no action - creation lives in New work. */
export function CadenceEmpty({
  title,
  description,
}: {
  title: string;
  description: string;
}): React.JSX.Element {
  return (
    <div className="grid h-full place-items-center px-6">
      <EmptyState title={title} description={description} />
    </div>
  );
}
