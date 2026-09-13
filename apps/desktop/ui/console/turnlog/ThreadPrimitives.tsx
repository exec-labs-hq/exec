import { useEffect, useState } from 'react';
import { Markdown } from '@astryxdesign/core/Markdown';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph } from '../../shared/icons.js';

export type ThreadActivityStatus = 'working' | 'completed' | 'waiting' | 'failed' | 'needs_attention';

export interface ThreadActivityEntry {
  id: string;
  label: string;
  detail?: string;
  result?: string;
  status: ThreadActivityStatus;
  metadata?: string;
}

export interface ThreadActivityTraceProps {
  label?: string;
  entries: ThreadActivityEntry[];
  defaultExpanded?: boolean;
}

export interface ThreadAssistantMessageProps {
  content: string;
  streaming?: boolean;
  onOpenLink?: (href: string) => void;
}

export interface ThreadApprovalChoice {
  id: string;
  label: string;
  description?: string;
}

export interface ThreadApprovalRequestProps {
  title: string;
  description?: string;
  choices: ThreadApprovalChoice[];
  choiceMode?: 'single' | 'multiple';
  submitLabel?: string;
  onSubmit: (choiceIds: string[]) => void | Promise<void>;
}

export interface ThreadCodeArtifactProps {
  filename: string;
  language?: string;
  code: string;
}

export interface ThreadQuestionRequestProps {
  prompt: string;
  choices?: string[];
  onSubmit: (answer: string) => void | Promise<void>;
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function useElapsed(running: boolean): string {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (!running) return undefined;
    const interval = window.setInterval(() => setSeconds((current) => current + 1), 1000);
    return () => window.clearInterval(interval);
  }, [running]);

  return formatElapsed(seconds);
}

const ACTIVITY_STATUS: Record<ThreadActivityStatus, { label: string; tone: string }> = {
  working: { label: 'Working', tone: 'bg-act' },
  completed: { label: 'Completed', tone: 'bg-primary' },
  waiting: { label: 'Waiting', tone: 'bg-muted-foreground' },
  failed: { label: 'Could not finish', tone: 'bg-destructive' },
  needs_attention: { label: 'Needs you', tone: 'bg-destructive' },
};

/** Compact, decorative work indicator for a running thread. */
export function ThreadLoadingIndicator({ label = 'Working' }: { label?: string }): React.JSX.Element {
  const elapsed = useElapsed(true);

  return (
    <div className="flex items-center gap-2.5" aria-live="polite">
      <span aria-hidden="true" className="grid grid-cols-3 gap-px">
        {Array.from({ length: 9 }, (_, index) => (
          <span
            key={index}
            className="thread-loading-pixel size-1 bg-primary"
            style={{ animationDelay: `calc(var(--duration-fast) * ${index})` }}
          />
        ))}
      </span>
      <span className="type-button text-foreground">{label}</span>
      <span className="type-mono tabular-nums text-muted-foreground">{elapsed}</span>
    </div>
  );
}

/** Expandable, structured activity supplied by a harness or the current core event stream. */
export function ThreadActivityTrace({
  label = 'Activity',
  entries,
  defaultExpanded = true,
}: ThreadActivityTraceProps): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const working = entries.some((entry) => entry.status === 'working');
  const status = working ? ACTIVITY_STATUS.working : ACTIVITY_STATUS[entries.at(-1)?.status ?? 'completed'];

  if (entries.length === 0) return null;

  return (
    <section className="w-full min-w-0 max-w-full" aria-label={label}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
        className="group flex items-center gap-2 rounded-sm px-1.5 py-1 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span aria-hidden="true" className={`size-1.5 rounded-pill ${status.tone}`} />
        <span className="type-button text-foreground">{working ? 'Working' : label}</span>
        <span className="type-hint normal-case tracking-normal text-muted-foreground">{entries.length}</span>
        <span className={`text-muted-foreground transition-transform duration-(--duration-fast) ${expanded ? 'rotate-180' : ''}`}>
          <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
        </span>
      </button>

      {expanded && (
        <div className="ml-2.5 border-l border-border pl-3">
          {entries.map((entry) => {
            const entryStatus = ACTIVITY_STATUS[entry.status];
            return (
              <div key={entry.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2 py-1.5">
                <span aria-hidden="true" className={`mt-1.5 size-1.5 rounded-pill ${entryStatus.tone}`} />
                <div className="min-w-0">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="type-button text-foreground">{entry.label}</span>
                    {entry.detail && <span className="type-caption min-w-0 text-muted-foreground">{entry.detail}</span>}
                  </div>
                  {entry.result && (
                    <pre className="mt-1 max-h-80 overflow-auto rounded-sm border border-border bg-sidebar px-2.5 py-1.5 type-mono text-muted-foreground break-words [overflow-wrap:anywhere] [word-break:break-word] whitespace-pre-wrap">
                      {entry.result}
                    </pre>
                  )}
                </div>
                <span className="type-hint whitespace-nowrap normal-case tracking-normal text-muted-foreground">{entry.metadata ?? entryStatus.label}</span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** Visible assistant text only. This component deliberately has no hidden-reasoning API. */
export function ThreadAssistantMessage({ content, streaming = false, onOpenLink }: ThreadAssistantMessageProps): React.JSX.Element {
  return (
    // `min-w-0` and `break-words` together are what make this readable in a
    // narrow pane. The reading column caps the width when there is room; without
    // these, a long path, URL, or identifier sets its own intrinsic minimum and
    // the text runs past the edge of a split pane instead of wrapping.
    <div
      className="mx-auto w-full min-w-0 max-w-full break-words [overflow-wrap:anywhere] [word-break:break-word] text-transcript text-foreground"
      aria-live={streaming ? 'polite' : undefined}
    >
      <Markdown
        density="default"
        headingLevelStart={3}
        isStreaming={streaming}
        autolink="gfm"
        contentWidth="100%"
        contentAlign="center"
        onLinkClick={(href, event) => {
          event.preventDefault();
          onOpenLink?.(href);
          return false;
        }}
      >
        {content}
      </Markdown>
    </div>
  );
}

/** One focused, harness-supplied approval request. */
export function ThreadApprovalRequest({
  title,
  description,
  choices,
  choiceMode = 'single',
  submitLabel = 'Continue',
  onSubmit,
}: ThreadApprovalRequestProps): React.JSX.Element {
  const [selected, setSelected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const hasChoice = selected.length > 0;

  const toggle = (id: string): void => {
    setSelected((current) => choiceMode === 'single'
      ? [id]
      : current.includes(id) ? current.filter((currentId) => currentId !== id) : [...current, id]);
  };

  const submit = async (): Promise<void> => {
    if (!hasChoice || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(selected);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="w-full min-w-0 max-w-full rounded-card border border-border bg-card p-3 shadow-inset-hairline" aria-label="Decision required">
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="mt-1 size-1.5 rounded-pill bg-act" />
        <div>
          <h2 className="type-button text-foreground">{title}</h2>
          {description && <p className="mt-1 type-caption text-muted-foreground">{description}</p>}
        </div>
      </div>
      <div className="mt-2 flex flex-col gap-0.5" role={choiceMode === 'single' ? 'radiogroup' : 'group'}>
        {choices.map((choice) => {
          const chosen = selected.includes(choice.id);
          return (
            <button
              key={choice.id}
              type="button"
              role={choiceMode === 'single' ? 'radio' : 'checkbox'}
              aria-checked={chosen}
              onClick={() => toggle(choice.id)}
              className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span aria-hidden="true" className={`flex size-4 shrink-0 items-center justify-center border border-border-strong ${choiceMode === 'single' ? 'rounded-pill' : 'rounded-sm'} ${chosen ? 'bg-primary text-primary-foreground' : 'text-transparent'}`}>
                <span className={`size-1.5 rounded-pill bg-current transition-transform duration-(--duration-fast) ${chosen ? 'scale-100' : 'scale-0'}`} />
              </span>
              <span className="type-caption text-foreground">{choice.label}</span>
              {choice.description && <span className="type-hint ml-auto normal-case tracking-normal text-muted-foreground">{choice.description}</span>}
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          disabled={!hasChoice || submitting}
          onClick={() => void submit()}
          className="rounded-sm bg-primary px-3 py-1.5 type-button text-primary-foreground transition-[background-color,opacity,transform] duration-(--duration-fast) enabled:hover:bg-primary/90 enabled:active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
        >
          {submitting ? 'Sending' : submitLabel}
        </button>
      </div>
    </section>
  );
}

/** One native free-form question with optional native suggestions. */
export function ThreadQuestionRequest({
  prompt,
  choices = [],
  onSubmit,
}: ThreadQuestionRequestProps): React.JSX.Element {
  const [selected, setSelected] = useState<string | null>(null);
  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const value = answer.trim() || selected;

  const submit = async (): Promise<void> => {
    if (!value || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(value);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="w-full min-w-0 max-w-full rounded-card border border-border bg-card p-3 shadow-inset-hairline" aria-label="Question from coding agent">
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="mt-1 size-1.5 rounded-pill bg-act" />
        <div>
          <h2 className="type-button text-foreground">Question</h2>
          <p className="mt-1 type-caption text-muted-foreground">{prompt}</p>
        </div>
      </div>
      {choices.length > 0 && (
        <div className="mt-2 flex flex-col gap-0.5" role="radiogroup" aria-label="Suggested answers">
          {choices.map((choice) => {
            const chosen = selected === choice;
            return (
              <button
                key={choice}
                type="button"
                role="radio"
                aria-checked={chosen}
                onClick={() => { setSelected(choice); setAnswer(''); }}
                className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span aria-hidden="true" className={`flex size-4 shrink-0 items-center justify-center rounded-pill border border-border-strong ${chosen ? 'bg-primary text-primary-foreground' : 'text-transparent'}`}>
                  <span className={`size-1.5 rounded-pill bg-current transition-transform duration-(--duration-fast) ${chosen ? 'scale-100' : 'scale-0'}`} />
                </span>
                <span className="type-caption text-foreground">{choice}</span>
              </button>
            );
          })}
        </div>
      )}
      <label className="mt-2 block">
        <span className="sr-only">Your answer</span>
        <textarea
          rows={2}
          value={answer}
          onChange={(event) => { setAnswer(event.target.value); if (event.target.value) setSelected(null); }}
          placeholder={choices.length > 0 ? 'Or write an answer' : 'Write an answer'}
          className="block w-full resize-y rounded-sm border border-border bg-background px-2 py-1.5 type-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          disabled={!value || submitting}
          onClick={() => void submit()}
          className="rounded-sm bg-primary px-3 py-1.5 type-button text-primary-foreground transition-[background-color,opacity,transform] duration-(--duration-fast) enabled:hover:bg-primary/90 enabled:active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
        >
          {submitting ? 'Sending' : 'Send answer'}
        </button>
      </div>
    </section>
  );
}

/** Bounded code artifact with a direct copy action. */
export function ThreadCodeArtifact({ filename, language, code }: ThreadCodeArtifactProps): React.JSX.Element {
  const [copied, setCopied] = useState(false);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="w-full min-w-0 max-w-full overflow-hidden rounded-card border border-border bg-card shadow-inset-hairline" aria-label={`${filename} code artifact`}>
      <header className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="min-w-0">
          <span className="type-button text-foreground">{filename}</span>
          {language && <span className="ml-2 type-hint normal-case tracking-normal text-muted-foreground">{language}</span>}
        </div>
        <button
          type="button"
          onClick={() => void copy()}
          className="rounded-sm px-2 py-1 type-button text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </header>
      <pre className="max-h-80 overflow-auto bg-sidebar px-2.5 py-2 type-mono text-foreground break-words [overflow-wrap:anywhere] [word-break:break-word] whitespace-pre-wrap">
        {code}
      </pre>
    </section>
  );
}
