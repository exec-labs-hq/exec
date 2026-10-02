/** Plain-language status for processing rows. Stored codes never reach the UI. */

const COPY: Readonly<Record<string, string>> = {
  connection: "Couldn't reach Exec. Trying again shortly.",
  sign_in: 'Sign in to continue.',
  lesson_limit: 'Lesson limit reached for today. Continues tomorrow.',
  // Lesson writer failures: a label of at most three words, never a sentence.
  writer_not_installed: 'Writer not installed',
  writer_disabled: 'Writer turned off',
  writer_signed_out: 'Sign in needed',
  writer_no_credits: 'No credits',
  writer_timed_out: 'Writer timed out',
  writer_unavailable: 'Writer failed',
  writer_unsupported: 'Not supported',
  writer_account_changed: 'Account changed',
  no_writer: 'No writer chosen',
  bad_output: 'Bad answer',
  idempotency_outcome_unknown: "The model result could not be confirmed. Check usage before retrying.",
};

export function attentionCopy(reason: string | null | undefined): string {
  if (!reason) return 'Something went wrong.';
  return COPY[reason] ?? (reason.endsWith('_limit')
    ? 'Daily limit reached. Continues tomorrow.'
    : 'Something went wrong.');
}
