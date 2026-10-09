const MARKDOWN_EXTENSION = '.md';

/**
 * The title to try on the given attempt: the title itself first, then the same
 * title with `-2`, `-3`, ... before its extension.
 *
 * Every candidate is derived from the original title, so a person's own digits
 * (`Plan-2024.md`) are never read as a counter.
 */
export function markdownTitleCandidate(title: string, attempt: number): string {
  if (attempt <= 1) return title;
  const hasExtension = title.toLowerCase().endsWith(MARKDOWN_EXTENSION);
  const stem = hasExtension ? title.slice(0, -MARKDOWN_EXTENSION.length) : title;
  const extension = hasExtension ? title.slice(-MARKDOWN_EXTENSION.length) : '';
  return `${stem}-${attempt}${extension}`;
}
