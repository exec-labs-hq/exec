import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import type { PromptDestinationOptions } from '../model/prompt-destination.js';
import { PromptDestinationMenu } from './PromptDestinationMenu.js';
import { usePromptDestinationPicker } from './usePromptDestinationPicker.js';

export interface PromptDestinationPickerProps {
  options: PromptDestinationOptions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpeningChange?: (opening: boolean) => void;
}

/** The docked Composer's workspace-scoped destination control. */
export function PromptDestinationPicker({
  options,
  open,
  onOpenChange,
  onOpeningChange,
}: PromptDestinationPickerProps): React.JSX.Element | null {
  const state = usePromptDestinationPicker({ options, open, onOpenChange, onOpeningChange });
  const {
    threadId,
    activeConversationId,
    activeConversationTitle,
    documents,
    selectedDocumentTabId,
    terminalTabs,
    selectedTerminalTabId,
  } = options;
  if (!threadId) return null;
  const selectedDocument = documents.find((document) => document.tabId === selectedDocumentTabId) ?? null;
  const selectedTerminal = terminalTabs.find((terminal) => terminal.tabId === selectedTerminalTabId) ?? null;
  const conversationSelected = selectedDocument === null && selectedTerminal === null;
  const selectedTitle = selectedTerminal?.title ?? selectedDocument?.title ?? activeConversationTitle;
  const newConversationTitle = conversationSelected && activeConversationId === null
    ? activeConversationTitle
    : 'New conversation';
  const activeIsLoaded = activeConversationId !== null
    && state.items.some((item) => item.conversationId === activeConversationId);

  return <div className="relative min-w-0 shrink">
    <button type="button" onClick={() => onOpenChange(!open)} className="flex h-6 min-w-0 max-w-[176px] items-center gap-1 rounded-sm px-1.5 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface " aria-haspopup="listbox" aria-expanded={open} aria-label={`Send to ${selectedTitle}`} title={selectedTitle}>
      <span className="shrink-0 text-muted-foreground">Send to</span>
      <span className="min-w-0 flex-1 truncate">{selectedTitle}</span>
      <span className="shrink-0"><Icon icon={ChevronDownGlyph} size="xsm" color="secondary" /></span>
    </button>
    {open && <PromptDestinationMenu options={options} conversationSelected={conversationSelected}
      newConversationTitle={newConversationTitle} activeIsLoaded={activeIsLoaded} onOpenChange={onOpenChange} {...state} />}
  </div>;
}
