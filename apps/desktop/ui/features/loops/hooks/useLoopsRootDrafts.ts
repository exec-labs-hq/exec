import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  emptyDraft,
  type LoopDraft,
} from '../model/loop-configuration.js';
import { describeLoop } from '../model/describe-loop.js';
import { templateById } from '../model/loop-templates.js';
import type { LoopsRootProps } from '../model/loops-root-props.js';

type DraftInputs = Pick<
  LoopsRootProps,
  'route' | 'projects' | 'draftObjective' | 'draftProjectId' | 'onNavigate'
>;

/** Draft state and entry points shared by the index, template shelf, and Home handoff. */
export function useLoopsRootDrafts({
  route,
  projects,
  draftObjective,
  draftProjectId,
  onNavigate,
}: DraftInputs) {
  const [draft, setDraft] = useState<LoopDraft | null>(null);
  const [describing, setDescribing] = useState(false);

  // Entering the form prepares its draft once. Rebuilding it on every render
  // would discard what the person is typing.
  useEffect(() => {
    if (route.kind === 'new') {
      setDraft((current) => {
        if (current) return current;
        const base = emptyDraft(draftProjectId ?? projects[0]?.id ?? '');
        if (!draftObjective?.trim()) return base;
        const read = describeLoop(draftObjective);
        return {
          ...base,
          name: read.name,
          objective: read.objective,
          type: read.type,
          schedule: read.schedule
            ? { ...read.schedule, timezone: base.schedule.timezone }
            : base.schedule,
        };
      });
    } else if (route.kind !== 'loop') {
      setDraft(null);
    }
  }, [route.kind, draftObjective, draftProjectId, projects]);

  // Moving to a different Loop abandons an edit in progress. Keeping the draft
  // would show one Loop's unsaved wording under another Loop's name.
  const routeLoopId = route.kind === 'loop' ? route.loopId : null;
  useEffect(() => {
    setDraft(null);
  }, [routeLoopId]);

  /** The Project a new Loop should start in, whatever route asked for it. */
  const defaultProjectId = useCallback(
    (): string => (route.kind === 'index' ? route.projectId : null) ?? projects[0]?.id ?? '',
    [projects, route],
  );

  const startDraft = useCallback((next: LoopDraft): void => {
    setDraft(next);
    onNavigate('loop-new');
  }, [onNavigate]);

  const createBlankDraft = useCallback(() => {
    startDraft(emptyDraft(defaultProjectId()));
  }, [defaultProjectId, startDraft]);

  const startFromTemplate = useCallback((templateId: string): void => {
    const template = templateById(templateId);
    if (!template) return;
    const base = emptyDraft(defaultProjectId());
    startDraft({
      ...base,
      name: template.name,
      objective: template.objective,
      type: template.type,
      maxRunSeconds: template.maxRunSeconds,
      schedule: template.schedule
        ? { ...template.schedule, timezone: base.schedule.timezone }
        : base.schedule,
    });
  }, [defaultProjectId, startDraft]);

  const startFromSentence = useCallback((sentence: string): void => {
    const read = describeLoop(sentence);
    const base = emptyDraft(defaultProjectId());
    setDescribing(false);
    startDraft({
      ...base,
      name: read.name,
      objective: read.objective,
      type: read.type,
      schedule: read.schedule
        ? { ...read.schedule, timezone: base.schedule.timezone }
        : base.schedule,
    });
  }, [defaultProjectId, startDraft]);

  return useMemo(() => ({
    createBlankDraft,
    describing,
    draft,
    setDescribing,
    setDraft,
    startFromSentence,
    startFromTemplate,
  }), [createBlankDraft, describing, draft, startFromSentence, startFromTemplate]);
}
