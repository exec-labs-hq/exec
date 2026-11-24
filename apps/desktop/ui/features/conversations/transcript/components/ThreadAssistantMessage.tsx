import {
  createContext,
  Fragment,
  memo,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Markdown } from '@astryxdesign/core/Markdown';
import { ChevronRight } from 'lucide-react';

import type { FileNode } from '../../../../entities/workspace/model/files.js';
import { showErrorToast } from '../../../../components/toast.js';
import { classifyWorkspaceLink } from '../../../../entities/workspace/model/workspace-link.js';
import { openExternalUrl } from '../../../../platform/tauri/window.js';
import { IntelligentUiBlock, hasIntelligentUi, splitMessage } from '../../../intelligent-ui/public.js';
import { MarkdownMath } from '../../../workspace/documents/markdown/public.js';
import type { ThreadAssistantMessageProps, WorkspaceFileLinkPort } from '../model/thread-primitives.js';
import { completedChecklist } from '../model/completed-checklist.js';

const WorkspaceFileLinkContext = createContext<WorkspaceFileLinkPort | undefined>(undefined);
const MARKDOWN_LINK_CLASS = 'interactive-surface text-primary underline';

interface ResolvedWorkspaceFile {
  relativePath: string;
  file: FileNode | null;
}

function TranscriptMarkdownLink({ href, children }: { href: string; children: ReactNode }): React.JSX.Element {
  const workspaceFileLinks = useContext(WorkspaceFileLinkContext);
  const target = classifyWorkspaceLink(href);
  const relativePath = target.kind === 'workspace-file' ? target.relativePath : null;
  const resolver = workspaceFileLinks?.resolveWorkspaceFileLink;
  const [resolved, setResolved] = useState<ResolvedWorkspaceFile | null>(null);

  useEffect(() => {
    if (!relativePath || !resolver) return;
    let live = true;
    void resolver(relativePath).then(
      (file) => { if (live) setResolved({ relativePath, file }); },
      () => { if (live) setResolved({ relativePath, file: null }); },
    );
    return () => { live = false; };
  }, [relativePath, resolver]);

  if (target.kind === 'external') {
    return (
      <a
        href={target.href}
        target="_blank"
        rel="noopener noreferrer"
        className={MARKDOWN_LINK_CLASS}
        onClick={(event) => {
          event.preventDefault();
          if (workspaceFileLinks?.openBrowserUrl) {
            workspaceFileLinks.openBrowserUrl(target.href);
          } else {
            void openExternalUrl(target.href).catch(() => {
              showErrorToast("Couldn't open link in your browser. Try again.", 'transcript:open-url');
            });
          }
        }}
      >
        {children}
      </a>
    );
  }
  const file = resolved?.relativePath === relativePath ? resolved.file : null;
  if (!file || !workspaceFileLinks) return <span>{children}</span>;
  return (
    <button
      type="button"
      className={`cursor-pointer appearance-none border-0 bg-transparent p-0 ${MARKDOWN_LINK_CLASS} outline-none focus-visible:ring-2 focus-visible:ring-ring`}
      onClick={() => workspaceFileLinks.openWorkspaceFile(file)}
    >
      {children}
    </button>
  );
}

const renderMarkdown = (text: string, streaming: boolean): React.JSX.Element => (
  <Markdown
    density="default"
    headingLevelStart={3}
    isStreaming={streaming}
    autolink="gfm"
    contentWidth="100%"
    contentAlign="center"
    components={{ link: TranscriptMarkdownLink, math: MarkdownMath }}
  >
    {text}
  </Markdown>
);

/** Visible assistant text only. This component deliberately has no hidden-reasoning API. */
export const ThreadAssistantMessage = memo(function ThreadAssistantMessage({
  content,
  streaming = false,
  messageKey,
  workspaceFileLinks,
}: ThreadAssistantMessageProps): React.JSX.Element {
  // A reply can carry interactive views between its prose. Replies without one take the plain path.
  const segments = useMemo(() => {
    const split = hasIntelligentUi(content) ? splitMessage(content) : null;
    return split?.some((segment) => segment.kind === 'view') ? split : null;
  }, [content]);
  const result = segments ? null : completedChecklist(content, streaming);
  const markdown = segments ? (
    <>
      {segments.map((segment, index) => {
        const last = index === segments.length - 1;
        if (segment.kind === 'markdown') return <Fragment key={index}>{renderMarkdown(segment.text, streaming && last)}</Fragment>;
        const ordinal = segments.slice(0, index).filter((earlier) => earlier.kind === 'view').length;
        const stateKey = messageKey ? `${messageKey}#${ordinal}` : null;
        return (
          <IntelligentUiBlock
            key={stateKey ?? index}
            source={segment.source}
            streaming={streaming && !segment.complete}
            stateKey={stateKey}
          />
        );
      })}
    </>
  ) : renderMarkdown(result ?? content, streaming);
  return (
    <WorkspaceFileLinkContext.Provider value={workspaceFileLinks}>
      <div
        className="mx-auto w-full min-w-0 max-w-full break-words [overflow-wrap:anywhere] [word-break:break-word] text-transcript text-foreground"
        aria-live={streaming ? 'polite' : undefined}
      >
        {result === null ? markdown : (
          <details className="group py-0.5">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm py-0.5 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <ChevronRight className="h-3 w-3 shrink-0 group-open:rotate-90" aria-hidden="true" />
              <span className="type-caption">Result</span>
            </summary>
            <div className="mt-1 border-l border-border pl-3">{markdown}</div>
          </details>
        )}
      </div>
    </WorkspaceFileLinkContext.Provider>
  );
});
