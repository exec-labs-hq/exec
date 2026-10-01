/** Plain-language status for processing rows. Stored codes never reach the UI. */

const COPY: Readonly<Record<string, string>> = {
  connection: "Couldn't reach Exec. Trying again shortly.",
  sign_in: 'Sign in to continue.',
  lesson_limit: 'Lesson limit reached for today. Continues tomorrow.',
  writer_unavailable: "Your lesson writer isn't available. Trying again shortly.",
  no_writer: 'Choose a lesson writer in Memory settings.',
  bad_output: "The lesson couldn't be written.",
  idempotency_outcome_unknown: "The model result could not be confirmed. Check usage before retrying.",
};

export function attentionCopy(reason: string | null | undefined): string {
  if (!reason) return 'Something went wrong.';
  return COPY[reason] ?? (reason.endsWith('_limit')
    ? 'Daily limit reached. Continues tomorrow.'
    : 'Something went wrong.');
}
