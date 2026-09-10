/**
 * The template shelf.
 *
 * A template is a filled-in form and nothing more. Choosing one opens the
 * normal Loop form with every field already set - name, objective, trigger,
 * days, time, limit - and the person edits it like any other draft. Nothing is
 * created until they say so, so a template can never quietly start work.
 *
 * The categories are the ones the catalog actually has. A category with a count
 * of zero would be a promise of templates nobody wrote.
 */
import { useMemo, useState } from "react";
import { Icon } from "@astryxdesign/core/Icon";
import { ChevronLeftGlyph } from "../../shared/icons.js";
import {
  COLUMN,
  CardGrid,
  Dot,
  LoopsHeader,
  LoopsScreen,
  Pill,
  PillGroup,
  SearchField,
  Toolbar,
} from "./loop-surfaces.js";
import {
  LOOP_TEMPLATES,
  TEMPLATE_CATEGORIES,
  countIn,
  templatesIn,
  type LoopTemplate,
  type TemplateCategory,
} from "./loop-templates.js";
import { formatDuration, scheduleSummary, triggerMeta } from "./loop-ui.js";

export function LoopTemplatesPage({
  onUseTemplate,
  onBack,
}: {
  onUseTemplate: (templateId: string) => void;
  onBack: () => void;
}): React.JSX.Element {
  const [category, setCategory] = useState<TemplateCategory | "all">("all");
  const [query, setQuery] = useState("");

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return templatesIn(category).filter(
      (template) =>
        !term ||
        template.name.toLowerCase().includes(term) ||
        template.blurb.toLowerCase().includes(term) ||
        template.objective.toLowerCase().includes(term),
    );
  }, [category, query]);

  return (
    <LoopsScreen>
      <div className={COLUMN}>
        <LoopsHeader
          eyebrow={
            <button
              type="button"
              className="flex items-center gap-1 rounded-sm outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
              onClick={onBack}
            >
              <Icon icon={ChevronLeftGlyph} size="xsm" color="inherit" />
              Loops
            </button>
          }
          title="Templates"
          subtitle="Presets for work Exec can do inside one Run of a Project you already have."
        />

        <Toolbar>
          <TemplateCategoryChips category={category} onChange={setCategory} />
          <div className="ml-auto">
            <SearchField
              label="Search templates"
              placeholder="Search"
              value={query}
              onChange={setQuery}
            />
          </div>
        </Toolbar>

        <CardGrid>
          {visible.map((template) => (
            <TemplateCard
              key={template.id}
              template={template}
              onSelect={() => onUseTemplate(template.id)}
            />
          ))}
        </CardGrid>

        {visible.length === 0 && (
          <p className="py-10 text-center text-[12.5px] text-muted-foreground">
            No template matches that search.
          </p>
        )}
      </div>
    </LoopsScreen>
  );
}

/** One category vocabulary on both the Loops home and the full shelf. */
export function TemplateCategoryChips({
  category,
  onChange,
}: {
  category: TemplateCategory | "all";
  onChange: (category: TemplateCategory | "all") => void;
}): React.JSX.Element {
  return (
    <PillGroup label="Template categories">
      <Pill
        label="All"
        count={LOOP_TEMPLATES.length}
        selected={category === "all"}
        onSelect={() => onChange("all")}
      />
      {TEMPLATE_CATEGORIES.map((entry) => (
        <Pill
          key={entry}
          label={entry}
          count={countIn(entry)}
          selected={category === entry}
          onSelect={() => onChange(entry)}
        />
      ))}
    </PillGroup>
  );
}

/**
 * One template.
 *
 * The footer states the cadence and the limit, because those are the two
 * fields a person is most likely to want to change, and seeing them before the
 * form opens is what makes the choice quick.
 */
export function TemplateCard({
  template,
  onSelect,
}: {
  template: LoopTemplate;
  onSelect: () => void;
}): React.JSX.Element {
  const trigger = triggerMeta(template.type);
  const cadence =
    template.type === "scheduled" && template.schedule
      ? scheduleSummary({ ...template.schedule, timezone: "" })
      : "On request";

  return (
    <button
      type="button"
      className="group flex min-h-[112px] flex-col rounded-card border border-border bg-card/40 p-3 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-card focus-visible:border-border-strong"
      onClick={onSelect}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground">
          <Icon icon={trigger.glyph} size="xsm" color="inherit" />
        </span>
        <span className="truncate text-[12.5px] font-medium text-foreground">
          {template.name}
        </span>
      </span>
      <span className="mt-2 text-[11.5px] leading-5 text-muted-foreground">
        {template.blurb}
      </span>
      <span className="mt-auto flex min-w-0 items-center pt-2.5 text-[10.5px] text-muted-foreground">
        <span className="truncate">{cadence}</span>
        <Dot />
        <span className="shrink-0">{formatDuration(template.maxRunSeconds)} limit</span>
      </span>
    </button>
  );
}
