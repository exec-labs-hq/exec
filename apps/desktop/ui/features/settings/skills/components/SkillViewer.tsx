import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Markdown } from '@astryxdesign/core/Markdown';

import { isExternalHttpUrl } from '../../../../entities/workspace/model/workspace-link.js';
import { openExternalUrl } from '../../../../platform/tauri/window.js';
import { orchestrationReadSkill } from '../../../orchestration/public.js';
import { BackGlyph } from '../../../../components/icons/index.js';
import { SettingsError } from '../../primitives/public.js';
import type { SkillViewerTarget } from '../model/skills.js';

interface SkillViewerProps {
  target: SkillViewerTarget;
  onBack: () => void;
}

function SkillMarkdownLink({ href, children }: { href: string; children: ReactNode }): React.JSX.Element {
  if (!isExternalHttpUrl(href)) return <span>{children}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary underline"
      onClick={(event) => {
        event.preventDefault();
        void openExternalUrl(href);
      }}
    >
      {children}
    </a>
  );
}

/** Read-only built-in or authored Skill document viewer. */
export function SkillViewer({ target, onBack }: SkillViewerProps): React.JSX.Element {
  const [body, setBody] = useState<string | null>(
    target.kind === 'user' || ('body' in target && target.body) ? target.body ?? null : null,
  );
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (target.kind === 'user' || ('body' in target && target.body)) {
      setBody(target.body ?? null);
      return;
    }
    let live = true;
    orchestrationReadSkill(target.name).then((value) => {
      if (live) setBody(value);
    }).catch(() => {
      if (live) setFailed(true);
    });
    return () => { live = false; };
  }, [target]);
  return (
    <div>
      <button type="button" onClick={onBack} className="-ml-1 flex items-center gap-1 rounded-sm px-1 py-0.5 type-hint normal-case tracking-normal text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <Icon icon={BackGlyph} size="xsm" color="inherit" />
        Skills
      </button>
      <h1 className="mt-2 type-display text-foreground">{target.label}</h1>
      <p className="mt-0.5 type-hint normal-case tracking-normal text-muted-foreground">
        {target.kind === 'builtin' ? 'Built-in Exec skill' : target.kind === 'user' ? 'Your skill' : 'Agent skill'}
      </p>
      <div className="mt-5">
        {failed ? <SettingsError message="This skill could not be read." /> : body === null ? (
          <p className="type-caption text-muted-foreground">Loading…</p>
        ) : (
          <div className="max-w-[640px] text-[13px] leading-relaxed text-foreground">
            <Markdown components={{ link: SkillMarkdownLink }}>
              {body}
            </Markdown>
          </div>
        )}
      </div>
    </div>
  );
}
