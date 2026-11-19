import { useState } from 'react';
import type { PullRequestAction } from '../../../../platform/tauri/git/pull-request-types.js';
import { usePullRequestProvider } from './PullRequestProvider.js';
import { compactInputClass, fieldClass, Submit } from './SourceControlControls.js';

type Run = (action: PullRequestAction) => Promise<boolean>;

export function PullRequestCreate({
  base,
  busy,
  run,
  headOid,
  published,
}: {
  base: string;
  busy: boolean;
  run: Run;
  headOid: string | null;
  published: boolean;
}): React.JSX.Element {
  const { capabilities, requestName } = usePullRequestProvider();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [target, setTarget] = useState(base);
  const [draft, setDraft] = useState(true);
  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!headOid || !published || capabilities.create === false) return;
        void run({ kind: 'create', title, body, base: target, draft: capabilities.draft && draft, headOid }).then(
          (ok) => {
            if (ok) {
              setTitle('');
              setBody('');
            }
          },
        );
      }}
    >
      {!published && (
        <p className="rounded-sm border border-border/70 bg-card/60 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
          Publish this branch before creating a {requestName}.
        </p>
      )}
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">Title</span>
        <input
          type="text"
          aria-label="Pull request title"
          placeholder="Give this change a clear title"
          className={compactInputClass}
          value={title}
          onChange={(event) => setTitle(event.target.value.slice(0, 256))}
          required
          disabled={busy}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">Base branch</span>
        <input
          type="text"
          aria-label="Pull request base branch"
          placeholder="Base branch"
          className={compactInputClass}
          value={target}
          onChange={(event) => setTarget(event.target.value.slice(0, 240))}
          required
          disabled={busy}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">Description</span>
        <textarea
          aria-label="Pull request description"
          placeholder="What changed and why?"
          className={fieldClass}
          rows={4}
          value={body}
          onChange={(event) => setBody(event.target.value.slice(0, 60000))}
          disabled={busy}
        />
      </label>
      <div className="flex items-center justify-between gap-2 pt-0.5">
        {capabilities.draft ? (
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-sm py-1 text-xs text-muted-foreground select-none hover:text-foreground">
            <input
              type="checkbox"
              className="size-3.5 cursor-pointer rounded-compact-control border-border accent-primary disabled:cursor-default disabled:opacity-45"
              checked={draft}
              onChange={(event) => setDraft(event.target.checked)}
              disabled={busy}
            />
            <span>Start as draft</span>
          </label>
        ) : (
          <span />
        )}
        <Submit
          label={`Create ${requestName}`}
          disabled={busy || capabilities.create === false || !headOid || !published || !title.trim() || !target.trim()}
        />
      </div>
    </form>
  );
}
