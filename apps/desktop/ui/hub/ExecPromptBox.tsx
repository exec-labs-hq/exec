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

export interface ExecPromptProjectOption {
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
  /** Block submission even when text is present (e.g. missing project). */
  isSubmitDisabled?: boolean;
  projectOptions?: ExecPromptProjectOption[];
  selectedProjectId?: string | null;
  onProjectChange?: (projectId: string | null) => void;
  onCreateProject?: () => void;
  onSubmit: (text: string) => void | Promise<void>;
}

/**
 * Shared Exec prompt surface.
 *
 * This is intentionally domain-agnostic: Work can use it for project/chat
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
  projectOptions = [],
  selectedProjectId = null,
  onProjectChange,
  onCreateProject,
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
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [projectSearch, setProjectSearch] = useState('');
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
    setSubmitting(true);
    try {
      await onSubmit(value);
      if (!preserveOnSubmit) setText('');
    } finally {
      setSubmitting(false);
      inputRef.current?.focus();
    }
  };

  const canSend = !!text.trim() && !submitting && !isSubmitDisabled;
  const selectedProject = projectOptions.find((project) => project.id === selectedProjectId) ?? null;
  const filteredProjects = projectOptions.filter((project) =>
    project.name.toLowerCase().includes(projectSearch.trim().toLowerCase()),
  );
  const showProjectSelector = compact && !!onProjectChange;

  if (compact) {
    return (
      <form
        onSubmit={(event) => void submit(event)}
        className="relative flex min-h-[128px] w-full min-w-0 flex-col rounded-[24px] border border-border-strong bg-card/90 px-5 py-4 shadow-inset-hairline backdrop-blur-xl transition-[border-color,box-shadow] duration-(--duration-medium) focus-within:border-foreground/18"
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
          className="block min-h-0 flex-1 resize-none bg-transparent p-0 text-[18px] leading-7 text-foreground outline-none placeholder:text-muted-foreground/70"
        />
        <div className="mt-4 flex items-center gap-1.5">
          <button
            type="button"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            aria-label="Add context"
          >
            <Icon icon={NewGlyph} size="sm" color="inherit" />
          </button>

          {showProjectSelector && (
            <div className="relative">
              <button
                type="button"
                className="group/project-pill flex h-[26px] max-w-[168px] items-center gap-1.5 rounded-md border border-border bg-muted/55 px-2 text-[11.5px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:border-border-strong hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                aria-haspopup="listbox"
                aria-expanded={projectPickerOpen}
                onClick={() => setProjectPickerOpen((open) => !open)}
              >
                <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                <span className="truncate">{selectedProject?.name ?? 'Choose project'}</span>
                {selectedProject ? (
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label="Remove selected project"
                    className="ml-0.5 hidden h-[18px] w-[18px] items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground group-hover/project-pill:flex"
                    onClick={(event) => {
                      event.stopPropagation();
                      onProjectChange(null);
                      setProjectPickerOpen(false);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return;
                      event.preventDefault();
                      event.stopPropagation();
                      onProjectChange(null);
                      setProjectPickerOpen(false);
                    }}
                  >
                    <Icon icon={EndGlyph} size="xsm" color="inherit" />
                  </span>
                ) : null}
              </button>

              {projectPickerOpen && (
                <div
                  role="listbox"
                  aria-label="Choose project"
                  className="absolute bottom-[calc(100%+7px)] left-0 z-50 w-[280px] overflow-hidden rounded-xl border border-border-strong bg-card/98 p-1.5 shadow-floating backdrop-blur-xl"
                >
                  <label className="mb-1 flex h-8 items-center gap-1.5 rounded-md px-2 text-muted-foreground">
                    <Icon icon={SearchGlyph} size="xsm" color="inherit" />
                    <input
                      value={projectSearch}
                      onChange={(event) => setProjectSearch(event.target.value)}
                      placeholder="Search projects"
                      className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
                    />
                  </label>

                  <div className="max-h-[160px] overflow-y-auto py-0.5">
                    {filteredProjects.length === 0 ? (
                      <p className="px-2 py-2 text-[12.5px] text-muted-foreground">No projects found.</p>
                    ) : filteredProjects.map((project) => {
                      const selected = project.id === selectedProjectId;
                      return (
                        <button
                          key={project.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onClick={() => {
                            onProjectChange(project.id);
                            setProjectPickerOpen(false);
                            setProjectSearch('');
                          }}
                          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                        >
                          <Icon icon={FolderGlyph} size="xsm" color="secondary" />
                          <span className="min-w-0 flex-1 truncate">{project.name}</span>
                          {selected && <span className="text-[14px] leading-none text-foreground">✓</span>}
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-1 border-t border-border pt-1">
                    <button
                      type="button"
                      className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                      onClick={() => {
                        setProjectPickerOpen(false);
                        onCreateProject?.();
                      }}
                    >
                      <Icon icon={NewGlyph} size="xsm" color="inherit" />
                      <span className="min-w-0 flex-1 truncate">New project</span>
                      <Icon icon={ChevronRightGlyph} size="xsm" color="secondary" />
                    </button>
                    {selectedProject && (
                      <button
                        type="button"
                        className="mt-1 flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                        onClick={() => {
                          onProjectChange(null);
                          setProjectPickerOpen(false);
                        }}
                      >
                        <Icon icon={EndGlyph} size="xsm" color="inherit" />
                        <span>Don’t work in a project</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            className="ml-auto flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            aria-label="Model"
          >
            <span>{modeLabel}</span>
            <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
          </button>
          {showSubmitButton && (
            <button
              type="submit"
              disabled={!canSend}
              className={
                'flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12.5px] font-medium transition-[background,color,opacity,transform] duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 active:scale-[0.98] ' +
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
        'flex w-full min-w-0 items-end gap-2 overflow-hidden border border-border-strong bg-card/90 shadow-inset-hairline backdrop-blur-xl ' +
        'transition-[border-color,box-shadow] duration-(--duration-medium) focus-within:border-foreground/18 ' +
        (compact ? 'rounded-card px-2.5 py-1.5' : 'rounded-t-2xl border-b-0 px-3 py-2.5 shadow-[0_-18px_46px_-28px_rgba(0,0,0,0.9)]')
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
          className="hidden h-8 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground sm:flex"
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
