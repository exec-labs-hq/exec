import { MessageSquare, Pencil } from 'lucide-react';
import { useState } from 'react';
import { CheckGlyph } from '../../../../components/icons/index.js';
import type {
  PullRequest,
  PullRequestAction,
} from '../../../../platform/tauri/git/pull-request-types.js';
import { usePullRequestProvider } from './PullRequestProvider.js';
import {
  Action,
  compactInputClass,
  CompactSelect,
  fieldClass,
  Submit,
} from './SourceControlControls.js';

type Run = (action: PullRequestAction) => Promise<boolean>;

export function CommentComposer({
  label = 'Add comment',
  busy,
  onSubmit,
}: {
  label?: string;
  busy: boolean;
  onSubmit: (body: string) => Promise<boolean>;
}): React.JSX.Element {
  const [body, setBody] = useState('');
  const canSubmit = !busy && Boolean(body.trim());

  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit(body).then((ok) => {
          if (ok) setBody('');
        });
      }}
    >
      <textarea
        aria-label={label}
        placeholder={label === 'Add comment' ? 'Leave a comment...' : 'Write a reply...'}
        rows={2}
        maxLength={60000}
        disabled={busy}
        value={body}
        onChange={(event) => setBody(event.target.value.slice(0, 60000))}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canSubmit) {
            event.preventDefault();
            event.currentTarget.closest('form')?.requestSubmit();
          }
        }}
        className={`${fieldClass} resize-none leading-snug`}
      />
      <Submit label={label} icon={MessageSquare} disabled={!canSubmit} fullWidth />
    </form>
  );
}

export function ReviewComposer({
  pr,
  busy,
  run,
}: {
  pr: PullRequest;
  busy: boolean;
  run: Run;
}): React.JSX.Element {
  const { capabilities } = usePullRequestProvider();
  const [body, setBody] = useState('');
  const [event, setEvent] = useState<'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'>('COMMENT');
  const canSubmit = !busy && (event === 'APPROVE' || Boolean(body.trim())) && pr.state === 'OPEN';

  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(submit) => {
        submit.preventDefault();
        void run({ kind: 'review', number: pr.number, headOid: pr.headRefOid, event, body }).then((ok) => {
          if (ok) setBody('');
        });
      }}
    >
      <CompactSelect
        ariaLabel="Review decision"
        value={event}
        disabled={busy}
        onChange={setEvent}
        options={[
          { value: 'COMMENT' as const, label: 'Comment' },
          ...(capabilities.approve ? [{ value: 'APPROVE' as const, label: 'Approve' }] : []),
          ...(capabilities.requestChanges
            ? [{ value: 'REQUEST_CHANGES' as const, label: 'Request changes' }]
            : []),
        ]}
      />
      <textarea
        aria-label="Review summary"
        placeholder="Summarize your review..."
        rows={2}
        maxLength={60000}
        disabled={busy}
        value={body}
        onChange={(changeEvent) => setBody(changeEvent.target.value.slice(0, 60000))}
        onKeyDown={(keyEvent) => {
          if ((keyEvent.metaKey || keyEvent.ctrlKey) && keyEvent.key === 'Enter' && canSubmit) {
            keyEvent.preventDefault();
            keyEvent.currentTarget.closest('form')?.requestSubmit();
          }
        }}
        className={`${fieldClass} resize-none leading-snug`}
      />
      <Submit label="Submit review" icon={CheckGlyph} disabled={!canSubmit} fullWidth />
    </form>
  );
}

export function PullRequestEdit({
  pr,
  busy,
  run,
}: {
  pr: PullRequest;
  busy: boolean;
  run: Run;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(pr.title);
  const [body, setBody] = useState(pr.body);
  const [baseline, setBaseline] = useState({ title: pr.title, body: pr.body });

  if (!open) {
    return (
      <Action
        icon={Pencil}
        fullWidth
        disabled={busy}
        onClick={() => {
          setBaseline({ title: pr.title, body: pr.body });
          setTitle(pr.title);
          setBody(pr.body);
          setOpen(true);
        }}
      >
        Edit title and description
      </Action>
    );
  }

  return (
    <form
      className="flex flex-col gap-1.5 rounded-compact-control border border-border bg-card/60 p-2"
      onSubmit={(event) => {
        event.preventDefault();
        void run({
          kind: 'edit',
          number: pr.number,
          title,
          body,
          expectedTitle: baseline.title,
          expectedBody: baseline.body,
        }).then((ok) => {
          if (ok) setOpen(false);
        });
      }}
    >
      <input
        type="text"
        aria-label="Pull request title"
        placeholder="Pull request title"
        value={title}
        onChange={(event) => setTitle(event.target.value.slice(0, 256))}
        disabled={busy}
        className={compactInputClass}
      />
      <textarea
        aria-label="Pull request description"
        placeholder="Describe this pull request..."
        value={body}
        onChange={(event) => setBody(event.target.value.slice(0, 60000))}
        disabled={busy}
        rows={3}
        className={`${fieldClass} resize-none leading-snug`}
      />
      <div className="grid grid-cols-2 gap-1.5">
        <Action disabled={busy} fullWidth onClick={() => setOpen(false)}>
          Cancel
        </Action>
        <Submit label="Save details" icon={CheckGlyph} disabled={busy || !title.trim()} fullWidth />
      </div>
    </form>
  );
}
