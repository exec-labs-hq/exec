const HEADER_SEARCH_LINES = 12;
const CHECKLIST_MARKER = '<!-- exec-checklist:v1 agent-managed -->';

/** `- [x] C12 ` at the start of an agent-managed checklist item. */
const CHECKLIST_ITEM_ID = /^(- \[[ x]\] )C[1-9][0-9]? /u;

/**
 * Hide the machine-only text from a rendered plan file: the fenced front
 * matter, the approval note under it (`plan.md` only), the checklist marker
 * comment, and the `C<n>` ids of the items after it, which only the agent
 * uses. Everything else is shown as written.
 */
export function stripPlanHeader(text: string, isPlan: boolean): string {
  return withoutChecklistMachinery(withoutHeader(text, isPlan));
}

function withoutChecklistMachinery(text: string): string {
  let inChecklist = false;
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === CHECKLIST_MARKER) {
      inChecklist = true;
      continue;
    }
    if (line.startsWith('## ')) inChecklist = false;
    lines.push(inChecklist ? line.replace(CHECKLIST_ITEM_ID, '$1') : line);
  }
  return lines.join('\n');
}

function withoutHeader(text: string, isPlan: boolean): string {
  const lines = text.split('\n');
  if (lines[0]?.trimEnd() !== '---') return text;
  const close = lines.slice(1, HEADER_SEARCH_LINES).findIndex((line) => line.trimEnd() === '---');
  if (close === -1) return text;
  let rest = lines.slice(close + 2);
  while (rest.length > 0 && rest[0]!.trim() === '') rest = rest.slice(1);
  if (isPlan && rest[0]?.startsWith('> ')) {
    rest = rest.slice(1);
    while (rest.length > 0 && rest[0]!.trim() === '') rest = rest.slice(1);
  }
  return rest.join('\n');
}
