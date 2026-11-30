import { useId, useState, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { Modal } from '../../../components/Modal.js';
import type { StudioInstructionsScope } from '../api/agent-instructions.js';
import {
  instructionsBytes,
  instructionsCopy,
  instructionsErrorCopy,
  instructionsTooLongCopy,
} from '../model/instructions-copy.js';
import { useAgentInstructions } from '../runtime/useAgentInstructions.js';

const kb = (bytes: number): string => (bytes / 1000).toFixed(1);
const DEFAULT_SAVE_ERROR = instructionsErrorCopy(null, 'save');
const CONFLICT_ERROR = instructionsErrorCopy({ code: 'conflict' }, 'save');

/** The files a save writes, drawn as quiet badges so the box reads as the file itself. */
function FileTabs({ includeClaude }: { includeClaude: boolean }): React.JSX.Element {
  return (
    <div className="flex items-center gap-1.5" aria-hidden="true">
      <span className="flex h-5 items-center rounded-sm border border-border bg-background px-1.5 type-mono text-foreground">AGENTS.md</span>
      {includeClaude && (
        <span className="flex h-5 items-center rounded-sm border border-border bg-background px-1.5 type-mono text-muted-foreground">CLAUDE.md</span>
      )}
    </div>
  );
}

/** Something edited and saved together with the text, such as a brand: shown above the box, applied before the file writes. */
export interface DialogCompanion {
  node: ReactNode | ((state: { saving: boolean }) => ReactNode);
  dirty: boolean;
  /** True while it holds a value that cannot be saved, so Save stays off. */
  invalid: boolean;
  /** True when editing is unavailable, so Save stays off. */
  disabled?: boolean;
  /** Runs before the text file is written, or on its own when only the companion changed. */
  apply: () => void;
}

/**
 * One plain box for a project's agent instructions. Saving writes `AGENTS.md` and `CLAUDE.md` in that
 * folder, so every coding agent reads the same file the way it reads any other project file.
 * With a `scope` the same box holds the style of one saved canvas or video, kept in its own folder.
 */
export function InstructionsDialog({ threadId, subject, scope, companion, onClose }: {
  threadId: string;
  /** What the text is for, such as the project, canvas or video name. */
  subject: string;
  scope?: StudioInstructionsScope;
  companion?: DialogCompanion;
  onClose: () => void;
}): React.JSX.Element {
  const id = useId();
  const copy = instructionsCopy(scope?.surface ?? null);
  const editor = useAgentInstructions(threadId, scope, copy.limit);
  const targetKey = `${threadId}\0${scope?.surface ?? ''}\0${scope?.slug ?? ''}`;
  const [seenTarget, setSeenTarget] = useState(targetKey);
  const [companionNotice, setCompanionNotice] = useState<string | null>(null);
  if (seenTarget !== targetKey) {
    setSeenTarget(targetKey);
    setCompanionNotice(null);
  }

  const ready = editor.phase === 'ready';
  const companionDisabled = companion?.disabled === true;
  // The text box cannot change before it has loaded, so a brand can still be saved when the file could not be read.
  const canSave = !companionDisabled && (editor.dirty || companion?.dirty === true) && !editor.tooLong && companion?.invalid !== true;
  const submit = (): void => {
    if (!canSave || editor.saving) return;
    setCompanionNotice(null);
    let appliedCompanion = false;
    if (companion?.dirty) {
      try {
        companion.apply();
        appliedCompanion = true;
      } catch {
        editor.clearError();
        setCompanionNotice('The style could not be saved. Try again.');
        return;
      }
    }
    if (!editor.dirty) {
      onClose();
      return;
    }
    void editor.save().then((ok) => {
      if (ok) {
        onClose();
        return;
      }
      if (appliedCompanion) {
        setCompanionNotice('Brand was saved, and the style notes could not be saved. Try again.');
      }
    });
  };

  const bytes = instructionsBytes(editor.draft);
  const helpMessage = editor.phase === 'loading'
    ? 'Loading...'
    : editor.phase === 'failed'
      ? (editor.loadError ?? instructionsErrorCopy(null, 'load'))
      : editor.tooLong
        ? instructionsTooLongCopy(copy.title)
        : editor.conflict
          ? CONFLICT_ERROR
          : copy.help;
  const inlineRetry = editor.phase === 'failed'
    ? () => void editor.reload()
    : !editor.tooLong && editor.conflict
      ? () => void editor.refreshSha256KeepDraft()
      : undefined;
  const toastAction = editor.conflict
    ? { label: 'Try again', onClick: () => void editor.refreshSha256KeepDraft() }
    : editor.phase === 'failed'
      ? { label: 'Try again', onClick: () => void editor.reload() }
      : undefined;
  const companionNode = typeof companion?.node === 'function' ? companion.node({ saving: editor.saving }) : companion?.node;

  return (
    <Modal
      open
      title={copy.title}
      subtitle={subject}
      width={560}
      density="compact"
      onClose={onClose}
      onSubmit={submit}
      busy={editor.saving}
      footer={<div className="flex w-full items-center justify-between gap-3">
        <span className="type-micro text-muted-foreground">{'\u2318'} Enter to save</span>
        <div className="flex items-center gap-2">
          <Button label="Cancel" variant="secondary" size="sm" onClick={onClose} isDisabled={editor.saving} />
          <Button type="submit" label="Save" variant="primary" size="sm" isLoading={editor.saving} isDisabled={!canSave} />
        </div>
      </div>}
    >
      <div className="flex flex-col gap-3">
        {companionNode}
        <label htmlFor={`${id}-text`} className="sr-only">{copy.title}</label>
        <div className="overflow-hidden rounded-sm border border-border bg-background transition-colors duration-(--duration-fast) focus-within:border-border-strong hover:border-border-strong">
          <div className="flex h-8 items-center justify-between border-b border-border bg-muted/30 px-2">
            <FileTabs includeClaude={scope === undefined} />
            <span className={`type-micro tabular-nums ${editor.tooLong ? 'text-destructive' : 'text-muted-foreground'}`}>
              {kb(bytes)} / {kb(copy.limit)} KB
            </span>
          </div>
          <textarea
            id={`${id}-text`}
            data-autofocus="true"
            value={editor.draft}
            rows={companion ? 6 : 12}
            disabled={!ready || editor.saving || companionDisabled}
            spellCheck={false}
            placeholder={ready ? copy.placeholder : ''}
            aria-invalid={editor.tooLong || undefined}
            aria-describedby={`${id}-help`}
            onChange={(event) => {
              setCompanionNotice(null);
              editor.setDraft(event.target.value);
            }}
            className={`block max-h-[50vh] ${companion ? 'min-h-[120px]' : 'min-h-[240px]'} w-full resize-none bg-transparent px-3 py-2.5 type-transcript leading-relaxed text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50`}
          />
        </div>
        <div className="flex items-center justify-between gap-3">
          <p id={`${id}-help`} className={`type-hint normal-case tracking-normal ${editor.tooLong ? 'text-destructive' : 'text-muted-foreground'}`}>
            {helpMessage}
          </p>
          {inlineRetry && (
            <Button type="button" label="Try again" variant="secondary" size="sm" onClick={inlineRetry} isDisabled={editor.saving} />
          )}
        </div>
        {companionNotice ? (
          <ErrorNotice
            title={companionNotice}
            description={editor.error && editor.error !== DEFAULT_SAVE_ERROR ? editor.error : undefined}
            action={toastAction}
            onDismiss={() => {
              setCompanionNotice(null);
              editor.clearError();
            }}
          />
        ) : editor.error ? (
          <ErrorNotice
            title={editor.error}
            action={toastAction}
            onDismiss={editor.clearError}
          />
        ) : null}
      </div>
    </Modal>
  );
}
