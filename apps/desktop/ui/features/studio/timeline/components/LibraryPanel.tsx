import { Button } from '@astryxdesign/core/Button';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { EmptyStateCard } from '../../../../components/EmptyStateCard.js';
import { IconAction } from '../../../../components/IconAction.js';
import { SearchGlyph, XGlyph } from '../../../../components/icons/index.js';

export function LibrarySearch({ label, placeholder, value, onChange }: {
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="flex h-7 min-w-0 items-center gap-1.5 rounded-sm border border-border bg-control pr-0.5 pl-2 text-muted-foreground transition-colors duration-(--duration-fast) hover:border-border-strong focus-within:border-border-strong focus-within:ring-1 focus-within:ring-ring">
      <span aria-hidden="true" className="inline-flex shrink-0">
        <Icon icon={SearchGlyph} size="xsm" color="inherit" />
      </span>
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        className="min-w-0 flex-1 bg-transparent pr-1.5 type-caption text-foreground outline-none placeholder:text-muted-foreground"
      />
      {value.length > 0 && (
        <IconAction
          size="compact"
          hasTooltip={false}
          icon={XGlyph}
          label={`Clear ${label.toLowerCase()}`}
          onClick={() => onChange('')}
        />
      )}
    </div>
  );
}

export function LibraryEmptyState({ icon, title, description, onReset }: {
  readonly icon: IconType;
  readonly title: string;
  readonly description: string;
  readonly onReset?: () => void;
}) {
  return (
    <div role="status" className="py-2">
      <EmptyStateCard
        variant="compact"
        icon={icon}
        title={title}
        description={description}
        action={onReset ? <Button label="Clear filters" variant="secondary" size="sm" onClick={onReset} /> : undefined}
      />
    </div>
  );
}
