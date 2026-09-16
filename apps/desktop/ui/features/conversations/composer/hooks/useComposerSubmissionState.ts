import { useState } from 'react';

export interface ComposerSendError {
  readonly message: string;
  readonly text: string;
}

/** Owns the visible result of a composer send and its busy reset. */
export function useComposerSubmissionState() {
  const [sendError, setSendError] = useState<ComposerSendError | null>(null);
  const [submitting, setSubmitting] = useState(false);

  return { sendError, setSendError, setSubmitting, submitting };
}
