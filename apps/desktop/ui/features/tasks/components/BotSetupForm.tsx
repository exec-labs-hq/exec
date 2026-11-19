import { useId, type ReactNode } from 'react';
import { BotAvatar } from '../../../components/BotAvatar.js';
import {
  PERSONAL_APPEARANCE_IDS,
  PERSONAL_APPEARANCE_LABELS,
  type PersonalAppearanceId,
} from '../../../entities/harness/model/personal-appearance.js';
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
  + 'outline-none placeholder:text-muted-foreground focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20 '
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
        {titleError && <p id={`${id}-name-error`} className="type-caption text-destructive">{titleError}</p>}
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-description`} className="type-caption font-medium text-foreground">Description</label>
        <textarea
          id={`${id}-description`}
          value={draft.description}
          maxLength={BOT_DESCRIPTION_MAX * 2}
          rows={4}
          disabled={disabled}
          placeholder="Describe what this bot should do and how it should respond."
          aria-invalid={descriptionError ? true : undefined}
          aria-describedby={`${id}-description-help${descriptionError ? ` ${id}-description-error` : ''}`}
          onChange={event => onChange({ ...draft, description: event.target.value })}
          className={`${field} max-h-48 resize-y py-2 leading-relaxed`}
        />
        <p id={`${id}-description-help`} className="type-caption text-muted-foreground">Shared with the coding agent you choose, on every request.</p>
        {descriptionError && <p id={`${id}-description-error`} className="type-caption text-destructive">{descriptionError}</p>}
      </div>
      {engineField}
      <fieldset className="flex min-w-0 flex-col gap-2" disabled={disabled}>
        <legend className="mb-2 type-caption font-medium text-foreground">Icon</legend>
        <div role="radiogroup" aria-label="Bot icon" className="grid grid-cols-8 gap-1.5">
          {PERSONAL_APPEARANCE_IDS.map((preset, index) => (
            <button
              key={preset}
              type="button"
              role="radio"
              aria-checked={previewPreset === preset}
              aria-label={PERSONAL_APPEARANCE_LABELS[preset]}
              tabIndex={previewPreset === preset ? 0 : -1}
              disabled={disabled}
              onClick={() => onChange({ ...draft, appearance: preset })}
              onKeyDown={event => {
                const offset = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
                  : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
                if (!offset || event.altKey || event.metaKey || event.ctrlKey) return;
                event.preventDefault();
                const next = (index + offset + PERSONAL_APPEARANCE_IDS.length) % PERSONAL_APPEARANCE_IDS.length;
                onChange({ ...draft, appearance: PERSONAL_APPEARANCE_IDS[next]! });
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
              }}
              className={`flex aspect-square min-w-0 items-center justify-center rounded-sm border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:opacity-50 ${previewPreset === preset ? 'border-primary/70 bg-primary/10' : 'border-transparent bg-muted/50 interactive-surface hover:border-border-strong'}`}
            >
              <BotAvatar preset={preset} size="md" />
            </button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
