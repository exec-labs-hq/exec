import type { ResourceCreateActions } from '../../../components/menu/ResourceCreateRows.js';
import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { BotAvatar } from '../../../components/BotAvatar.js';
import { EditGlyph, MicGlyph } from '../../../components/icons/index.js';
import type { PersonalIdentity, PersonalIdentityPort } from '../../../entities/harness/model/personal-appearance.js';
import { usePersonalIdentityEditor } from '../runtime/usePersonalIdentityEditor.js';
import { PersonalIdentityEditor } from './PersonalIdentityEditor.js';
import { TaskResourceCreateMenu } from './TaskResourceCreateMenu.js';
import type { PersonalBotEngine } from '../model/personal-bot-engine.js';

/** What the host supplies for a bot header: its resolved identity and the port that edits it. */
export interface PersonalBotBinding {
  accountId: string | null;
  identity: PersonalIdentity;
  engine?: PersonalBotEngine;
  port: PersonalIdentityPort;
  /** Absent for an archived bot, which is read-only. */
  readOnly?: boolean;
  onTalk?: () => void;
  onSaved: (identity: PersonalIdentity) => void;
}

/** Bot identity and the actions that belong to its chat, above the overview and Files. */
export function PersonalBotHeader({ binding, createActions }: {
  binding: PersonalBotBinding | null;
  createActions?: ResourceCreateActions;
}): React.JSX.Element {
  return (
    <header aria-label="Bot header" className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3">
      {binding && <>
        <BotAvatar preset={binding.identity.appearance.preset} size="sm" />
        <h1 className="min-w-0 flex-1 truncate type-caption font-medium text-foreground">{binding.identity.title}</h1>
      </>}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {binding && !binding.readOnly && <IdentityActions binding={binding} />}
        {createActions && !binding?.readOnly && <TaskResourceCreateMenu actions={createActions} />}
      </div>
    </header>
  );
}

function IdentityActions({ binding }: { binding: PersonalBotBinding }): React.JSX.Element {
  const { identity } = binding;
  const [open, setOpen] = useState(false);
  const editor = usePersonalIdentityEditor({ ...binding, onSaved: (next) => { binding.onSaved(next); setOpen(false); } });
  return <>
    {binding.onTalk && (
      <button type="button" aria-label={`Talk to ${identity.title}`} onClick={binding.onTalk}
        className="flex h-6 w-6 items-center justify-center rounded-pill text-muted-foreground outline-none interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <Icon icon={MicGlyph} size="xsm" color="inherit" />
      </button>
    )}
    <button type="button" aria-label={`Edit ${identity.title}`} onClick={() => setOpen(true)}
      className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
      <Icon icon={EditGlyph} size="xsm" color="inherit" />
    </button>
    {open && <PersonalIdentityEditor open accountId={binding.accountId} engine={binding.engine} identity={identity} editor={editor} onClose={() => { editor.reset(); setOpen(false); }} />}
  </>;
}
