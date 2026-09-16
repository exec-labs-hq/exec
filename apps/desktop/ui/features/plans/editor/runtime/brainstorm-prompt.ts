/** Build the read-only planning request from the exact saved draft baseline. */
export function buildBrainstormPrompt(body: string, anchorSection: string | null, prompt: string): string {
  return [
    'You are extending an existing Exec plan.',
    'Return the complete updated markdown plan in your response.',
    'Do not rewrite, reword, reorder, or delete any existing line.',
    'Do not explain your reasoning. Do not answer in prose.',
    'Do not modify any file. If you have nothing to add, return the original plan unchanged.',
    anchorSection
      ? `Add your content under the "${anchorSection}" section.`
      : 'Append your content as a new section at the end of the document.',
    '',
    `The request: ${prompt}`,
    '',
    'Current plan:',
    body,
  ].join('\n');
}

/** Remove only an optional Markdown fence from a plan turn response. */
export function markdownResponse(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```$/, '')
    : trimmed;
}
