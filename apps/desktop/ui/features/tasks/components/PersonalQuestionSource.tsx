import { useEffect, useMemo } from 'react';
import { useOpenQuestions, type RunView } from '../../orchestration/public.js';

export type PersonalOpenQuestions = ReturnType<typeof useOpenQuestions>;

/**
 * Reads one Run's open questions and reports them upward, so the surrounding
 * tree keeps its identity (and scroll position) whether or not a Run exists yet.
 */
export function PersonalQuestionSource({ run, onChange }: {
  run: RunView;
  onChange: (questions: PersonalOpenQuestions | null) => void;
}): null {
  const { byWorkerId, answer } = useOpenQuestions(run);
  // useOpenQuestions returns a fresh object per render; reporting that would loop through the parent.
  const questions = useMemo(() => ({ byWorkerId, answer }), [byWorkerId, answer]);
  useEffect(() => { onChange(questions); }, [questions, onChange]);
  useEffect(() => () => { onChange(null); }, [onChange]);
  return null;
}
