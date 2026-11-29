import { useId } from 'react';
import type { PersonalAppearanceId } from '../../../entities/harness/model/personal-appearance.js';
import { HarnessIcon } from '../../agents/public.js';
import type { useInlineBotCreation } from '../../tasks/public.js';
import { BotLookPicker } from './BotLookPicker.js';

export type BotCreation = ReturnType<typeof useInlineBotCreation>;

const field = 'h-8 w-full min-w-0 rounded-sm border border-border bg-background px-2.5 type-caption text-foreground outline-none '
  + 'placeholder:text-muted-foreground hover:border-border-strong focus:border-border-strong focus-visible:ring-2 focus-visible:ring-ring/20 disabled:opacity-50';
const label = 'type-hint normal-case tracking-normal text-muted-foreground';

const BLOCKED: Readonly<Record<'loading' | 'no_agent', string>> = {
  loading: 'Looking for your coding agents...',
  no_agent: 'No coding agent is ready yet. Set one up in Settings, then make your bot from the sidebar.',
};

/** The name and look for a new bot. It is only drafted here; Exec saves it when setup finishes. */
export function BotStepBody({ creation }: { creation: BotCreation }): React.JSX.Element {
  const id = useId();
  const { draft, setDraft, blocker, engineName, engineId } = creation;
  const preset: PersonalAppearanceId = draft.appearance === 'default' ? 'teal' : draft.appearance;
  const unavailable = blocker === 'loading' || blocker === 'no_agent';
  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-name`} className={label}>Name</label>
        <input
          id={`${id}-name`}
          data-autofocus="true"
          autoComplete="off"
          value={draft.title}
          maxLength={1_024}
          disabled={unavailable}
          placeholder="e.g. Atlas"
          onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          className={field}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-about`} className={label}>What it helps with <span className="text-muted-foreground/70">(optional)</span></label>
        <input
          id={`${id}-about`}
          autoComplete="off"
          value={draft.description}
          disabled={unavailable}
          placeholder="e.g. Reviews my pull requests"
          onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          className={field}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <span className={label}>Look</span>
        <BotLookPicker value={preset} disabled={unavailable} onChange={(next) => setDraft({ ...draft, appearance: next })} />
      </div>
      {unavailable ? (
        <p role="status" className="type-caption text-muted-foreground">{BLOCKED[blocker]}</p>
      ) : engineName ? (
        <p className="flex items-center gap-1.5 type-hint normal-case tracking-normal text-muted-foreground">
          <HarnessIcon harnessId={engineId ?? ''} label="" />
          Runs on {engineName}
        </p>
      ) : null}
    </div>
  );
}
