import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import {
  ChevronDownGlyph,
  ChevronRightGlyph,
  EndGlyph,
  FolderGlyph,
  MicGlyph,
  NewGlyph,
  ReasoningGlyph,
  RunGlyph,
  SearchGlyph,
} from '../shared/icons.js';

export interface ExecPromptRepositoryOption {
  id: string;
  name: string;
}

export interface ExecPromptBoxProps {
  placeholder?: string;
  modeLabel?: string;
  submitLabel?: string;
  layout?: 'home' | 'docked';
  autoFocus?: boolean;
  /** Controlled prompt text. Pair with `onTextChange`. */
  value?: string;
  /** Initial text for the uncontrolled case. */
  defaultValue?: string;
  onTextChange?: (text: string) => void;
  /** Keep the text after a successful submit (e.g. multi-step flows). */
  preserveOnSubmit?: boolean;
  /** Render an inline submit button inside the compact toolbar. */
  showSubmitButton?: boolean;
  /** Block submission even when text is present (e.g. missing repository). */
  isSubmitDisabled?: boolean;
  /** Explain why a blocked submission cannot continue. */
  onSubmitBlocked?: () => void;
  repositoryOptions?: ExecPromptRepositoryOption[];
  selectedRepositoryId?: string | null;
  onRepositoryChange?: (repositoryId: string | null) => void;
  onCreateRepository?: () => void;
  onSubmit: (text: string) => void | Promise<void>;
}

/**
 * Shared Exec prompt surface.
 *
 * This is intentionally domain-agnostic: Work can use it for repository/chat
 * prompts, and Code can keep evolving toward it without reimplementing the
 * same textarea + toolbar shell in every surface. Mode-specific behavior stays
 * in the caller through `onSubmit`.
 */
export function ExecPromptBox({
  placeholder = 'Type / for quick access',
  modeLabel = 'Think',
  submitLabel = 'Send',
  layout = 'home',
  autoFocus = false,
  value,
  defaultValue = '',
  onTextChange,
  preserveOnSubmit = false,
  showSubmitButton = false,
  isSubmitDisabled = false,
  onSubmitBlocked,
  repositoryOptions = [],
  selectedRepositoryId = null,
  onRepositoryChange,
  onCreateRepository,
  onSubmit,
}: ExecPromptBoxProps): React.JSX.Element {
  const controlled = value !== undefined;
  const [internalText, setInternalText] = useState(defaultValue);
  const text = controlled ? value : internalText;
  const setText = (next: string): void => {
    if (!controlled) setInternalText(next);
    onTextChange?.(next);
  };
  const [submitting, setSubmitting] = useState(false);
  const [repositoryPickerOpen, setRepositoryPickerOpen] = useState(false);
  const [repositorySearch, setRepositorySearch] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const compact = layout === 'home';

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = '0px';
    const min = compact ? 34 : 38;
    const cap = compact ? 96 : Math.min(180, window.innerHeight * 0.25);
    input.style.height = `${Math.max(min, Math.min(input.scrollHeight, cap))}px`;
    input.style.overflowY = input.scrollHeight > cap ? 'auto' : 'hidden';
  }, [compact, text]);

  const submit = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault();
    const value = text.trim();
    if (!value || submitting) return;
    if (isSubmitDisabled) {
      onSubmitBlocked?.();
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit(value);
      if (!preserveOnSubmit) setText('');
    } finally {
      setSubmitting(false);
      inputRef.current?.focus();
    }
  };

  const hasPrompt = !!text.trim() && !submitting;
  const canSend = hasPrompt && !isSubmitDisabled;
  const selectedRepository = repositoryOptions.find((repository) => repository.id === selectedRepositoryId) ?? null;
  const filteredRepositorys = repositoryOptions.filter((repository) =>
    repository.name.toLowerCase().includes(repositorySearch.trim().toLowerCase()),
  );
  const showRepositorySelector = compact && !!onRepositoryChange;

  if (compact) {
    return (
      <form
        onSubmit={(event) => void submit(event)}
        className="relative flex min-h-[116px] w-full min-w-0 flex-col rounded-pill border border-border-strong bg-card/90 px-5 py-4 shadow-inset-hairline backdrop-blur-xl transition-[border-color,box-shadow] duration-(--duration-medium) focus-within:border-border-strong"
      >
        <textarea
          ref={inputRef}
          rows={1}
          value={text}
          autoFocus={autoFocus}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
          placeholder={placeholder}
          aria-label="Prompt"
          className="type-caption block min-h-0 flex-1 resize-none bg-transparent p-0 text-foreground outline-none placeholder:text-muted-foreground/70"
        />
        <div className="mt-4 flex items-center gap-1.5">
          <button
            type="button"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            aria-label="Add context"
          >
            <Icon icon={NewGlyph} size="sm" color="inherit" />
          </button>

          {showRepositorySelector && (
            <div className="relative">
              <div className="group/repository-pill relative flex h-[26px] max-w-[168px] rounded-sm border border-border bg-muted/55 text-[11.5px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:border-border-strong hover:bg-muted hover:text-foreground focus-within:border-border-strong">
                <button
                  type="button"
                  className={'flex min-w-0 flex-1 items-center gap-1.5 px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/70 ' + (selectedRepository ? 'pr-7' : '')}
                  aria-haspopup="listbox"
                  aria-expanded={repositoryPickerOpen}
                  onClick={() => setRepositoryPickerOpen((open) => !open)}
                >
                  <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                  <span className="truncate">{selectedRepository?.name ?? 'Choose repository'}</span>
                </button>
                {selectedRepository ? (
                  <button
                    type="button"
                    aria-label={`Remove ${selectedRepository.name} repository`}
                    className="absolute inset-y-0 right-0 flex w-7 items-center justify-center rounded-r-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                    onClick={() => {
                      onRepositoryChange(null);
                      setRepositoryPickerOpen(false);
                      setRepositorySearch('');
                    }}
                  >
                    <Icon icon={EndGlyph} size="xsm" color="inherit" />
                  </button>
                ) : null}
              </div>

              {repositoryPickerOpen && (
                <div
                  role="listbox"
                  aria-label="Choose repository"
                  className="absolute bottom-[calc(100%+7px)] left-0 z-50 w-[280px] overflow-hidden rounded-card border border-border-strong bg-card/98 p-1.5 shadow-floating backdrop-blur-xl"
                >
                  <label className="mb-1 flex h-8 items-center gap-1.5 rounded-sm px-2 text-muted-foreground">
                    <Icon icon={SearchGlyph} size="xsm" color="inherit" />
                    <input
                      value={repositorySearch}
                      onChange={(event) => setRepositorySearch(event.target.value)}
                      placeholder="Search repositories"
                      className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
                    />
                  </label>

                  <div className="max-h-[160px] overflow-y-auto py-0.5">
                    {filteredRepositorys.length === 0 ? (
                      <p className="px-2 py-2 text-[12.5px] text-muted-foreground">
                        {repositoryOptions.length === 0 ? 'No repository exists.' : 'No repositories found.'}
                      </p>
                    ) : filteredRepositorys.map((repository) => {
                      const selected = repository.id === selectedRepositoryId;
                      return (
                        <button
                          key={repository.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onClick={() => {
                            onRepositoryChange(repository.id);
                            setRepositoryPickerOpen(false);
                            setRepositorySearch('');
                          }}
                          className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                        >
                          <Icon icon={FolderGlyph} size="xsm" color="secondary" />
                          <span className="min-w-0 flex-1 truncate">{repository.name}</span>
                          {selected && <span className="text-[14px] leading-none text-foreground">✓</span>}
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-1 border-t border-border pt-1">
                    <button
                      type="button"
                      className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                      onClick={() => {
                        setRepositoryPickerOpen(false);
                        onCreateRepository?.();
                      }}
                    >
                      <Icon icon={NewGlyph} size="xsm" color="inherit" />
                      <span className="min-w-0 flex-1 truncate">New repository</span>
                      <Icon icon={ChevronRightGlyph} size="xsm" color="secondary" />
                    </button>
                    {selectedRepository && (
                      <button
                        type="button"
                        className="mt-1 flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                        onClick={() => {
                          onRepositoryChange(null);
                          setRepositoryPickerOpen(false);
                          setRepositorySearch('');
                        }}
                      >
                        <Icon icon={EndGlyph} size="xsm" color="inherit" />
                        <span>Don’t work in this repository</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            className="ml-auto flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-[13px] font-medium text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            aria-label="Model"
          >
            <span>{modeLabel}</span>
            <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
          </button>
          {showSubmitButton && (
            <button
              type="submit"
              disabled={!hasPrompt}
              aria-disabled={isSubmitDisabled || undefined}
              className={
                'flex h-8 items-center gap-1.5 rounded-sm px-3 text-[12.5px] font-medium transition-[background,color,opacity,transform] duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 active:scale-[0.98] ' +
                (canSend ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'bg-muted text-muted-foreground/55')
              }
              aria-label={submitLabel}
            >
              <span>{submitLabel}</span>
              <Icon icon={RunGlyph} size="xsm" color="inherit" />
            </button>
          )}
        </div>
      </form>
    );
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className={
        'flex w-full min-w-0 items-end gap-2 overflow-hidden border border-border-strong bg-card/90 backdrop-blur-xl ' +
        'transition-[border-color,box-shadow] duration-(--duration-medium) focus-within:border-border-strong ' +
        (compact ? 'rounded-card px-2.5 py-1.5 shadow-inset-hairline' : 'rounded-t-2xl border-b-0 px-3 py-2.5 shadow-floating')
      }
    >
      <button
        type="button"
        className="mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border-strong text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
        aria-label="Add context"
      >
        <Icon icon={NewGlyph} size="sm" color="inherit" />
      </button>

      <textarea
        ref={inputRef}
        rows={1}
        value={text}
        autoFocus={autoFocus}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
        placeholder={placeholder}
        aria-label="Prompt"
        className="mb-0.5 block min-h-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-[14px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/70"
      />

      <div className="mb-0.5 flex shrink-0 items-center gap-2">
        <button
          type="button"
          className="hidden h-8 items-center gap-1.5 rounded-sm px-2 text-[12px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground sm:flex"
          aria-label="Reasoning mode"
        >
          <Icon icon={ReasoningGlyph} size="xsm" color="inherit" />
          <span>{modeLabel}</span>
        </button>
        <button
          type="button"
          className="flex h-8 w-8 items-center justify-center rounded-full bg-foreground text-background transition-transform duration-(--duration-fast) active:scale-95"
          aria-label="Voice input"
        >
          <Icon icon={MicGlyph} size="sm" color="inherit" />
        </button>
        <button
          type="submit"
          disabled={!canSend}
          className={
            'flex h-8 w-8 items-center justify-center rounded-full transition-[background,color,opacity,transform] duration-(--duration-fast) active:scale-95 ' +
            (canSend ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground/55')
          }
          aria-label={submitLabel}
        >
          <Icon icon={RunGlyph} size="sm" color="inherit" />
        </button>
      </div>
    </form>
  );
}
