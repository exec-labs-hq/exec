import { useEffect, useMemo, useState } from 'react';
import { documentTitleParts, markdownTitleCanSave, type DocumentFile } from '../model.js';

/** The file name, status, and Save action that share one title draft. */
export function useDocumentFileControls(file: DocumentFile | null, readOnly: boolean): {
  name: React.ReactNode;
  status: React.ReactNode;
  save: React.ReactNode;
} {
  const { stem, extension } = useMemo(() => documentTitleParts(file?.title ?? ''), [file?.title]);
  const [draftTitle, setDraftTitle] = useState(stem);
  useEffect(() => setDraftTitle(stem), [stem]);

  if (!file) return { name: null, status: null, save: null };

  const nextTitle = `${draftTitle}${extension}`;
  const unsaved = file.path === null || file.dirty || nextTitle !== file.title;
  const titleIsValid = markdownTitleCanSave(draftTitle);
  const requestSave = (): void => {
    if (readOnly || file.saving || !titleIsValid || !unsaved) return;
    file.onSave(nextTitle);
  };

  return {
    name: (
      <label
        className="flex h-7 min-w-0 max-w-44 shrink-0 items-center rounded-sm bg-muted px-2 font-mono type-micro text-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-agent"
        title={file.path ?? 'Not saved yet'}
      >
        <span className="sr-only">Markdown file name</span>
        <input
          value={draftTitle}
          disabled={readOnly}
          maxLength={156}
          onChange={(event) => setDraftTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            requestSave();
          }}
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          aria-label="Markdown file name"
        />
        <span className="shrink-0 text-muted-foreground">{extension}</span>
      </label>
    ),
    status: (
      <>
        {file.saving && <span className="shrink-0 type-hint normal-case tracking-normal text-muted-foreground" aria-live="polite">Saving</span>}
        {file.saveError && <span className="max-w-48 shrink-0 truncate type-hint normal-case tracking-normal text-destructive" role="alert">{file.saveError}</span>}
      </>
    ),
    save: (
      <button
        type="button"
        disabled={readOnly || !unsaved || !titleIsValid || file.saving}
        onClick={requestSave}
        className="flex h-7 shrink-0 items-center rounded-compact-control bg-primary px-2.5 type-button text-primary-foreground outline-none transition-[opacity,transform] duration-(--duration-fast) enabled:hover:opacity-90 enabled:active:scale-95 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-agent disabled:cursor-default disabled:bg-muted disabled:text-muted-foreground"
      >
        Save
      </button>
    ),
  };
}
