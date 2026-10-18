import type { ReactNode } from 'react';
import { Markdown } from '@astryxdesign/core/Markdown';

import { isExternalHttpUrl } from '../../../../entities/workspace/model/workspace-link.js';
import { openExternalUrl } from '../../../../platform/tauri/window.js';
import { MarkdownMath } from '../../../workspace/documents/markdown/public.js';
import { stripFrontmatter } from '../model/skill-files.js';

function SkillMarkdownLink({ href, children }: { href: string; children: ReactNode }): React.JSX.Element {
  if (!isExternalHttpUrl(href)) return <span>{children}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="interactive-surface text-primary underline"
      onClick={(event) => {
        event.preventDefault();
        void openExternalUrl(href);
      }}
    >
      {children}
    </a>
  );
}

/** Rendered Markdown with external links routed through the native browser adapter. */
export function SkillMarkdown({ body }: { body: string }): React.JSX.Element {
  return (
    <div className="px-6 py-5 text-[13px] leading-relaxed text-foreground">
      {/* Full-width blocks: Astryx sizes each code block to its own content unless told otherwise. */}
      <Markdown contentWidth="100%" components={{ link: SkillMarkdownLink, math: MarkdownMath }}>{stripFrontmatter(body)}</Markdown>
    </div>
  );
}
