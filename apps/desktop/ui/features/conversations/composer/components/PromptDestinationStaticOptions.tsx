import { Icon } from '@astryxdesign/core/Icon';

import {
  CheckGlyph,
  ConversationsGlyph,
  DocumentGlyph,
  NewGlyph,
} from '../../../../components/icons/index.js';
import { HarnessIcon } from '../../../agents/public.js';
import type { PromptDestinationOptions } from '../model/prompt-destination.js';
import { promptDestinationOptionClassName } from './prompt-destination-option-class.js';

interface PromptDestinationStaticOptionsProps {
  options: PromptDestinationOptions;
  activeIsLoaded: boolean;
  conversationSelected: boolean;
  newConversationTitle: string;
  onOpenChange: (open: boolean) => void;
}

/** Synchronous document, terminal, and active-conversation menu rows. */
export function PromptDestinationStaticOptions({
  options,
  activeIsLoaded,
  conversationSelected,
  newConversationTitle,
  onOpenChange,
}: PromptDestinationStaticOptionsProps): React.JSX.Element {
  const {
    activeConversationId,
    activeConversationTitle,
    documents,
    selectedDocumentTabId,
    terminalTabs,
    selectedTerminalTabId,
    onNewConversation,
    onSelectConversation,
    onSelectDocument,
    onSelectTerminalTab,
  } = options;

  return <>
    {documents.length > 0 && <div role="group" aria-label="Documents">
      <p aria-hidden="true" className="px-2 pb-0.5 pt-1 type-micro text-muted-foreground">Documents</p>
      {documents.map((document) => {
        const selected = document.tabId === selectedDocumentTabId;
        return <button key={document.tabId} type="button" role="option" aria-selected={selected}
          onClick={() => { onSelectDocument(document.tabId); onOpenChange(false); }} title={document.title}
          className={promptDestinationOptionClassName(selected)}>
          <Icon icon={DocumentGlyph} size="xsm" color="secondary" />
          <span className="min-w-0 flex-1 truncate">{document.title}</span>
          {selected && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
        </button>;
      })}
    </div>}
    {terminalTabs.length > 0 && <div role="group" aria-label="Terminal agents">
      <p aria-hidden="true" className="px-2 pb-0.5 pt-1.5 type-micro text-muted-foreground">Terminal agents</p>
      {terminalTabs.map((terminal) => {
        const selected = terminal.tabId === selectedTerminalTabId;
        return <button key={terminal.tabId} type="button" role="option" aria-selected={selected}
          onClick={() => { onSelectTerminalTab(terminal.tabId); onOpenChange(false); }} title={terminal.title}
          className={promptDestinationOptionClassName(selected)}>
          <HarnessIcon harnessId={terminal.icon} label="" />
          <span className="min-w-0 flex-1 truncate">{terminal.title}</span>
          {selected && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
        </button>;
      })}
    </div>}
    {(documents.length > 0 || terminalTabs.length > 0) && (
      <p aria-hidden="true" className="px-2 pb-0.5 pt-1.5 type-micro text-muted-foreground">Conversations</p>
    )}
    <button type="button" role="option" aria-selected={conversationSelected && activeConversationId === null}
      onClick={() => { onNewConversation(); onOpenChange(false); }}
      className={promptDestinationOptionClassName(conversationSelected && activeConversationId === null)}>
      <Icon icon={NewGlyph} size="xsm" color="secondary" />
      <span className="min-w-0 flex-1 truncate">{newConversationTitle}</span>
      {conversationSelected && activeConversationId === null && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
    </button>
    {activeConversationId && !activeIsLoaded && <button type="button" role="option" aria-selected={conversationSelected}
      onClick={() => { onSelectConversation(); onOpenChange(false); }}
      className={promptDestinationOptionClassName(conversationSelected)}>
      <Icon icon={ConversationsGlyph} size="xsm" color="secondary" />
      <span className="min-w-0 flex-1 truncate">{activeConversationTitle}</span>
      {conversationSelected && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
    </button>}
  </>;
}
