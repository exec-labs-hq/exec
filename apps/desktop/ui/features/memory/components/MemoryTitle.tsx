import { renderMarkdownInline } from '../../workspace/public.js';

/** Title formatting remains safe inside headings and row buttons. */
export function MemoryTitle({ children, className = '' }: { children: string; className?: string }): React.JSX.Element {
  return <span className={`[&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono ${className}`.trim()}>
    {renderMarkdownInline(children)}
  </span>;
}
