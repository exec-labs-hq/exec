import { useId, type ReactNode } from 'react';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import type { PersonalAppearanceId } from '../../../entities/harness/model/personal-appearance.js';
import { BotAppearancePicker } from './BotAppearancePicker.js';
import { BOT_DESCRIPTION_MAX, type IdentityDraft } from '../model/identity-editor.js';

export interface BotSetupFormProps {
  draft: IdentityDraft;
  previewPreset: PersonalAppearanceId;
  disabled?: boolean;
  titleError?: string | null;
  descriptionError?: string | null;
  engineField?: ReactNode;
  onChange: (draft: IdentityDraft) => void;
}

const field = 'w-full min-w-0 rounded-sm border border-border bg-background px-3 type-caption text-foreground '
  + 'outline-none placeholder:text-muted-foreground hover:border-border-strong focus:border-border-strong focus-visible:ring-2 focus-visible:ring-ring/20 '
  + 'disabled:cursor-not-allowed disabled:opacity-50';

/** The same name, instructions and icon fields are used for setup and later edits. */
export function BotSetupForm({ draft, previewPreset, disabled = false, titleError, descriptionError, engineField, onChange }: BotSetupFormProps): React.JSX.Element {
  const id = useId();
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-name`} className="type-caption font-medium text-foreground">Name</label>
        <input
          id={`${id}-name`}
          data-autofocus="true"
          autoComplete="off"
          value={draft.title}
          maxLength={1_024}
          disabled={disabled}
          placeholder="e.g. Research partner"
          aria-invalid={titleError ? true : undefined}
          aria-describedby={titleError ? `${id}-name-error` : undefined}
          onChange={event => onChange({ ...draft, title: event.target.value })}
          className={`${field} h-9`}
        />
        {titleError && (
          <>
            <span id={`${id}-name-error`} className="sr-only">{titleError}</span>
            <ErrorNotice title={titleError} />
          </>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-description`} className="type-caption font-medium text-foreground">Instructions</label>
        <textarea
          id={`${id}-description`}
          value={draft.description}
          maxLength={BOT_DESCRIPTION_MAX * 2}
          rows={4}
          disabled={disabled}
          placeholder="What this bot should do and how it should respond. e.g. You triage my inbox. Keep replies short."
          aria-invalid={descriptionError ? true : undefined}
          aria-describedby={`${id}-description-help${descriptionError ? ` ${id}-description-error` : ''}`}
          onChange={event => onChange({ ...draft, description: event.target.value })}
          className={`${field} max-h-48 resize-y py-2 leading-relaxed`}
        />
        <p id={`${id}-description-help`} className="type-caption text-muted-foreground">Shared with the coding agent you choose, on every request.</p>
        {descriptionError && (
          <>
            <span id={`${id}-description-error`} className="sr-only">{descriptionError}</span>
            <ErrorNotice title={descriptionError} />
          </>
        )}
      </div>
      {engineField}
      <fieldset className="flex min-w-0 flex-col gap-2" disabled={disabled}>
        <legend className="mb-2 type-caption font-medium text-foreground">Icon</legend>
        <BotAppearancePicker value={previewPreset} disabled={disabled} onChange={appearance => onChange({ ...draft, appearance })} />
      </fieldset>
    </div>
  );
}
