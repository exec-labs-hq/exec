import { MarkdownPreview } from '../../workspace/public.js';

/** Memory text (lessons, evidence, replies) is markdown, so show it rendered like a document. */
export function MemoryMarkdown({ children, className = '' }: { children: string; className?: string }): React.JSX.Element {
  return (
    <div className={`min-w-0 break-words ${className}`.trim()}>
      <MarkdownPreview content={children} className="exec-doc-compact" />
    </div>
  );
}
