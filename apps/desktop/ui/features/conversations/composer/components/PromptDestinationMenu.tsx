import type { ConversationListItem } from '../../../../entities/harness/model/conversation.js';
import type { PromptDestinationOptions } from '../model/prompt-destination.js';
import { PromptDestinationConversationChoices } from './PromptDestinationConversationChoices.js';
import { PromptDestinationStaticOptions } from './PromptDestinationStaticOptions.js';

interface PromptDestinationMenuProps {
  options: PromptDestinationOptions;
  activeIsLoaded: boolean;
  conversationSelected: boolean;
  hasNextPage: boolean;
  items: readonly ConversationListItem[];
  loading: 'idle' | 'first' | 'more';
  loadError: boolean;
  newConversationTitle: string;
  openingId: string | null;
  selectionError: boolean;
  onOpenChange: (open: boolean) => void;
  loadMore: () => void;
  retryFirstPage: () => void;
  selectConversation: (item: ConversationListItem) => Promise<void>;
}

/** Visible destination groups in the same order as the legacy picker. */
export function PromptDestinationMenu({
  options,
  activeIsLoaded,
  conversationSelected,
  hasNextPage,
  items,
  loading,
  loadError,
  newConversationTitle,
  openingId,
  selectionError,
  onOpenChange,
  loadMore,
  retryFirstPage,
  selectConversation,
}: PromptDestinationMenuProps): React.JSX.Element {
  return (
    <div
      role="listbox"
      aria-label="Destinations"
      className="absolute bottom-[calc(100%+6px)] right-0 z-40 flex max-h-[288px] w-[280px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-card border border-border-strong bg-card"
    >
      <div className="min-h-0 overflow-y-auto p-1">
        <PromptDestinationStaticOptions
          options={options}
          activeIsLoaded={activeIsLoaded}
          conversationSelected={conversationSelected}
          newConversationTitle={newConversationTitle}
          onOpenChange={onOpenChange}
        />
        <PromptDestinationConversationChoices
          activeConversationId={options.activeConversationId}
          conversationSelected={conversationSelected}
          hasNextPage={hasNextPage}
          items={items}
          loading={loading}
          loadError={loadError}
          openingId={openingId}
          selectionError={selectionError}
          loadMore={loadMore}
          retryFirstPage={retryFirstPage}
          selectConversation={selectConversation}
        />
      </div>
    </div>
  );
}
