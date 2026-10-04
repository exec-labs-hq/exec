import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { Markdown } from '@astryxdesign/core/Markdown';

import type { FileNode } from '../../../../entities/workspace/model/files.js';
import { classifyWorkspaceLink } from '../../../../entities/workspace/model/workspace-link.js';
import { openExternalUrl } from '../../../../platform/tauri/window.js';
import type { ThreadAssistantMessageProps, WorkspaceFileLinkPort } from '../model/thread-primitives.js';

const WorkspaceFileLinkContext = createContext<WorkspaceFileLinkPort | undefined>(undefined);
const MARKDOWN_LINK_CLASS = 'text-primary underline';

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
            void openExternalUrl(target.href);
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

/** Visible assistant text only. This component deliberately has no hidden-reasoning API. */
export function ThreadAssistantMessage({
  content,
  streaming = false,
  workspaceFileLinks,
}: ThreadAssistantMessageProps): React.JSX.Element {
  return (
    <WorkspaceFileLinkContext.Provider value={workspaceFileLinks}>
      <div
        className="mx-auto w-full min-w-0 max-w-full break-words [overflow-wrap:anywhere] [word-break:break-word] text-transcript text-foreground"
        aria-live={streaming ? 'polite' : undefined}
      >
        <Markdown
          density="default"
          headingLevelStart={3}
          isStreaming={streaming}
          autolink="gfm"
          contentWidth="100%"
          contentAlign="center"
          components={{ link: TranscriptMarkdownLink }}
        >
          {content}
        </Markdown>
      </div>
    </WorkspaceFileLinkContext.Provider>
  );
}
