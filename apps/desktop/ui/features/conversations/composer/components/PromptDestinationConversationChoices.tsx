import { Icon } from '@astryxdesign/core/Icon';

import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { PickerMenuSkeleton } from '../../../../components/skeletons/index.js';
import { CheckGlyph, ConversationsGlyph } from '../../../../components/icons/index.js';
import { HarnessIcon } from '../../../agents/public.js';
import type { ConversationListItem } from '../../../../entities/harness/model/conversation.js';
import { promptDestinationOptionClassName } from './prompt-destination-option-class.js';

interface PromptDestinationConversationChoicesProps {
  activeConversationId: string | null;
  conversationSelected: boolean;
  hasNextPage: boolean;
  items: readonly ConversationListItem[];
  loading: 'idle' | 'first' | 'more';
  loadError: boolean;
  openingId: string | null;
  selectionError: boolean;
  loadMore: () => void;
  retryFirstPage: () => void;
  selectConversation: (item: ConversationListItem) => Promise<void>;
}

/** Cursor-paged durable conversation choices and their recovery states. */
export function PromptDestinationConversationChoices({
  activeConversationId,
  conversationSelected,
  hasNextPage,
  items,
  loading,
  loadError,
  openingId,
  selectionError,
  loadMore,
  retryFirstPage,
  selectConversation,
}: PromptDestinationConversationChoicesProps): React.JSX.Element {
  return <>
    {loading === 'first' ? <PickerMenuSkeleton count={3} /> : loadError && items.length === 0 ? (
      <div className="px-2 py-2" role="status">
        <p className="type-caption text-muted-foreground">Couldn&apos;t load conversations.</p>
        <button type="button" onClick={retryFirstPage} className="mt-1 rounded-sm px-1 py-0.5 type-button text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted">Try again</button>
      </div>
    ) : items.length === 0 ? <p className="px-2 py-2 type-caption text-muted-foreground">No saved conversations yet</p> : items.map((item) => {
      const selected = conversationSelected && item.conversationId === activeConversationId;
      const selecting = openingId === item.conversationId;
      return <button key={item.conversationId} type="button" role="option" aria-selected={selected}
        disabled={openingId !== null} onClick={() => void selectConversation(item)} title={item.title}
        className={promptDestinationOptionClassName(selected)}>
        {item.agentId ? <HarnessIcon harnessId={item.agentId} label="" /> : <Icon icon={ConversationsGlyph} size="xsm" color="secondary" />}
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        {selecting ? <LoadingIndicator size="sm" label="Opening conversation" visuallyHidden className="shrink-0" /> : selected ? <Icon icon={CheckGlyph} size="xsm" color="inherit" /> : null}
      </button>;
    })}
    {selectionError && <p className="px-2 py-1.5 type-caption text-danger" role="status">Couldn&apos;t open this conversation. Try again.</p>}
    {loadError && items.length > 0 && <button type="button" onClick={loadMore}
      disabled={loading !== 'idle' || !hasNextPage}
      className="flex h-8 w-full items-center rounded-sm px-2 text-left type-button text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted disabled:cursor-wait disabled:opacity-60">Try again</button>}
    {loading === 'more' && <LoadingIndicator label="Loading more conversations" className="px-2 py-1.5 type-caption text-muted-foreground" />}
    {!loadError && loading !== 'more' && hasNextPage && <button type="button" onClick={loadMore} className="flex h-8 w-full items-center rounded-sm px-2 text-left type-button text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted">Load more conversations</button>}
  </>;
}
