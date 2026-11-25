import { useState } from 'react';

import type { SendAttemptTarget } from '../model/target-fence.js';

export interface ComposerSendError {
  readonly message: string;
  readonly text: string;
  /** Replaces the default "couldn't send" headline for a failure that is not a send. */
  readonly title?: string;
  readonly target?: SendAttemptTarget;
  /** A transferred prompt retries without inheriting context from the receiving chat. */
  readonly omitContext?: boolean;
}

/** Owns the visible result of a composer send and its busy reset. */
export function useComposerSubmissionState() {
  const [sendError, setSendError] = useState<ComposerSendError | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submittingTarget, setSubmittingTarget] = useState<SendAttemptTarget | null>(null);

  return { sendError, setSendError, setSubmitting, submitting, submittingTarget, setSubmittingTarget };
}
