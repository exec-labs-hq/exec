/**
 * The instruction, and the four rules that keep a turn to one file.
 *
 * They are guidance, not a sandbox: the agent runs with its normal tool access.
 * What is actually enforced is downstream - the document is restored whenever a
 * turn ends abnormally, and every other file in the worktree remains visible in
 * Changes exactly as it would for any other agent edit.
 */
export function documentTurnPrompt(path: string, instruction: string): string {
  return [
    'You are editing one Markdown document for a person using the Exec editor.',
    `The document is ${path}.`,
    'Read it, apply the request below, and write the complete updated document back to that exact path.',
    'Write it through a sibling temporary file and an atomic rename, so the document is never half-written.',
    'The person is watching the document while you work. When the request needs several sections, write the whole document again after each one rather than only at the end, so they see it fill in. Every write must be a complete, valid document.',
    'Preserve every byte the request does not ask you to change, including the file name.',
    'Do not create, delete, or modify any other file.',
    'Do not answer in prose. The updated document is your only deliverable.',
    '',
    `The request: ${instruction}`,
  ].join('\n');
}
