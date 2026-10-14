import { useLayoutEffect, useRef, useState } from 'react';
import { SettingsSegmented, SettingsStatus } from '../../settings/public.js';
import { assessCandidate } from '../model/candidate-review.js';
import type { MemoryCandidateRecord, MemoryScopeKind, ProjectSummary } from '../model/types.js';
import { ProjectSwitcher } from './ProjectSwitcher.js';
import { MemoryMarkdown } from './MemoryMarkdown.js';
import { MemoryTitle } from './MemoryTitle.js';

export interface CandidateDraftFormProps {
  candidate: MemoryCandidateRecord;
  targetTitle?: string;
  title: string;
  body: string;
  scope: MemoryScopeKind;
  onTitleChange: (value: string) => void;
  onBodyChange: (value: string) => void;
  onScopeChange: (value: MemoryScopeKind) => void;
  projectId: string | null;
  projects: readonly ProjectSummary[];
  onProjectChange: (projectId: string | null) => void;
}

export function CandidateDraftForm({
  candidate, targetTitle, title, body, scope, onTitleChange, onBodyChange, onScopeChange,
  projectId, projects, onProjectChange,
}: CandidateDraftFormProps): React.JSX.Element {
  const assessment = assessCandidate({ ...candidate, title, body, scope_kind: scope });
  const lessonRef = useRef<HTMLTextAreaElement>(null);
  const [editing, setEditing] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const saveAction = candidate.relation === 'adds_detail'
    ? 'Extend existing memory'
    : candidate.relation === 'replaces'
      ? 'Replace existing memory'
      : 'Create new memory';
  const saveDetail = candidate.relation === 'new'
    ? 'This lesson will be saved as a separate memory.'
    : 'This action targets the memory selected during drafting.';

  useLayoutEffect(() => {
    const lesson = lessonRef.current;
    if (!lesson) return;
    const fit = () => {
      lesson.style.height = 'auto';
      if (lesson.scrollHeight > 0) lesson.style.height = `${lesson.scrollHeight}px`;
    };
    fit();
    const container = lesson.parentElement;
    if (typeof ResizeObserver === 'undefined' || !container) return;
    let lastWidth = container.clientWidth;
    const observer = new ResizeObserver(() => {
      if (container.clientWidth === lastWidth) return;
      lastWidth = container.clientWidth;
      fit();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [body, editing]);

  return (
    <section aria-labelledby="suggested-lesson-heading" className="overflow-hidden rounded-card border border-border bg-card/70 shadow-panel">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 id="suggested-lesson-heading" className="type-caption font-semibold text-foreground">Suggested lesson</h2>
        {assessment.needsRewrite && <SettingsStatus label="Needs rewrite" tone="attention" />}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/30 px-4 py-3">
        <div className="min-w-0">
          <p className="type-hint normal-case tracking-normal text-muted-foreground">Save action</p>
          <p className="mt-0.5 type-caption font-medium text-foreground">{saveAction}</p>
          <p className="mt-0.5 type-hint normal-case tracking-normal text-muted-foreground">
            {(candidate.relation === 'adds_detail' || candidate.relation === 'replaces') && targetTitle
              ? <>Existing memory: <MemoryTitle>{targetTitle}</MemoryTitle></> : saveDetail}
          </p>
        </div>
        <SettingsStatus label={candidate.relation === 'new' ? 'Set automatically' : 'Agent selected'} tone="neutral" />
      </div>

      <div className="flex flex-col gap-2.5 px-4 py-3.5">
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="candidate-title" className="type-hint normal-case tracking-normal text-muted-foreground">Title</label>
            <button type="button" onClick={() => setEditingTitle((value) => !value)}
              aria-label={editingTitle ? 'Preview title' : 'Edit title'} aria-pressed={editingTitle}
              className="rounded-sm px-1.5 py-0.5 type-hint normal-case tracking-normal font-medium text-primary interactive-surface hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {editingTitle ? 'Preview' : 'Edit'}
            </button>
          </div>
          {editingTitle ? (
            <input
              id="candidate-title"
              value={title}
              onChange={(event) => onTitleChange(event.target.value)}
              className="h-9 w-full rounded-sm border border-border bg-background/60 px-3 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) focus:border-border-strong focus-visible:ring-2 focus-visible:ring-ring"
            />
          ) : (
            <div id="candidate-title" className="rounded-sm border border-border bg-background/40 px-3.5 py-2.5">
              {title.trim() ? <MemoryTitle className="type-caption font-medium">{title}</MemoryTitle> : <p className="type-caption text-muted-foreground">No title yet.</p>}
            </div>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="candidate-body" className="type-hint normal-case tracking-normal text-muted-foreground">Lesson</label>
            <button
              type="button"
              onClick={() => setEditing((value) => !value)}
              aria-label={editing ? 'Preview lesson' : 'Edit lesson'}
              aria-pressed={editing}
              className="rounded-sm px-1.5 py-0.5 type-hint normal-case tracking-normal font-medium text-primary interactive-surface hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {editing ? 'Preview' : 'Edit'}
            </button>
          </div>
          {editing ? (
            <textarea
              ref={lessonRef}
              id="candidate-body"
              value={body}
              onChange={(event) => onBodyChange(event.target.value)}
              rows={2}
              className="w-full resize-none overflow-hidden rounded-sm border border-border bg-background/60 px-3 py-2.5 font-mono text-[12px] leading-relaxed text-foreground outline-none transition-colors duration-(--duration-fast) focus:border-border-strong focus-visible:ring-2 focus-visible:ring-ring"
            />
          ) : (
            <div id="candidate-body" className="rounded-sm border border-border bg-background/40 px-3.5 py-3">
              {body.trim() ? <MemoryMarkdown>{body}</MemoryMarkdown> : <p className="type-caption text-muted-foreground">No lesson text yet.</p>}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Scope</span>
          <SettingsSegmented value={scope} options={[{ value: 'project', label: 'Project' }, { value: 'user_global', label: 'Across projects' }]} onChange={onScopeChange} ariaLabel="Select memory scope" />
        </div>
        {scope === 'project' && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="type-hint normal-case tracking-normal text-muted-foreground">Project</span>
            <ProjectSwitcher projects={projects} projectId={projectId} allowAll={false} onChange={onProjectChange} />
          </div>
        )}
      </div>

      <div className="border-t border-border bg-muted/30 px-4 py-3">
        <p className="type-hint normal-case tracking-normal text-muted-foreground">Why this was suggested</p>
        <p className="mt-1 type-caption leading-relaxed text-foreground/85">{assessment.rationale}</p>
        {assessment.needsRewrite && <p className="mt-2 type-caption text-warning">{assessment.issues.join(' ')} Rewrite it as an instruction an agent can follow, or dismiss it.</p>}
        {assessment.scopeNote && <p className="mt-2 type-caption text-muted-foreground">{assessment.scopeNote}</p>}
      </div>
    </section>
  );
}
