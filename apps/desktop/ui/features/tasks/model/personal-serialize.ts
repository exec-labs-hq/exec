import type { PersonalContent, PersonalResult, PersonalWorkRow } from './personal-types.js';

const KIND_COPY = { file: 'File', document: 'Document', artifact: 'Artifact', canvas: 'Canvas', browser: 'Browser page' } as const;

export const personalResultKind = (result: PersonalResult): string => KIND_COPY[result.resource.kind];
export const personalResultState = (result: PersonalResult): string => result.resource.state === 'draft' ? 'Draft' : 'Saved';

function resultLine(result: PersonalResult): string {
  return `Result: ${result.resource.title} (${personalResultKind(result)}, ${personalResultState(result)})`;
}

function rowLines(row: PersonalWorkRow): string[] {
  return [`Work: ${row.title} - ${row.label}`,
    ...(row.cause ? [row.cause] : []),
    ...row.questions.map((q) => `Needs your answer: ${q.text}`),
    ...row.results.map(resultLine),
    ...(row.missing.length ? [`Could not find: ${row.missing.join(', ')}`] : [])];
}

/**
 * The one serializer for copy, export, notices and speech. It accepts only the
 * personal union and writes closed friendly copy for every non-message entry.
 */
export function serializePersonalContent(content: readonly PersonalContent[]): string {
  return content.map((entry) => {
    switch (entry.kind) {
      case 'message': return [...(entry.attachments ?? []).map((a) => `Attached: ${a.name}`), entry.text]
        .filter(Boolean).join('\n');
      case 'work': return entry.rows.flatMap(rowLines).join('\n');
      case 'result': return resultLine(entry);
      case 'decision': return entry.state === 'pending' ? `Needs your decision: ${entry.prompt}`
        : `Decision: ${entry.prompt}${entry.answer.trim() ? ` - ${entry.answer.trim()}` : ''}`;
    }
  }).filter(Boolean).join('\n\n');
}
