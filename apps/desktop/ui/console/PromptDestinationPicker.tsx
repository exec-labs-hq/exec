import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { LoadingIndicator } from '../shared/LoadingIndicator.js';
import {
  CONVERSATION_PAGE_SIZE,
  listHarnessConversationPage,
  type ConversationListItem,
} from '../shared/ipc.js';
import {
  CheckGlyph,
  ChevronDownGlyph,
  ConversationsGlyph,
  DocumentGlyph,
  NewGlyph,
} from '../shared/icons.js';
import { mergeAppend } from './conversation-list.js';
import { HarnessIcon } from './HarnessIcon.js';
import type { PromptDestinationOptions } from './prompt-destination.js';

type LoadingState = 'idle' | 'first' | 'more';

interface PromptDestinationPickerProps {
  options: PromptDestinationOptions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpeningChange?: (opening: boolean) => void;
}

/**
 * The docked prompt box's destination picker.
 *
 * Documents, conversations, and Terminal agents are listed apart because they
 * have different lifecycles. Terminal options are already-open tabs, so they
 * are synchronous and never paged. Conversations remain durable rows that are
 * cursor-paged in Rust-owned newest-first order.
 */
export function PromptDestinationPicker({
  options,
  open,
  onOpenChange,
  onOpeningChange,
}: PromptDestinationPickerProps): React.JSX.Element | null {
  const {
    threadId,
    activeConversationId,
    activeConversationTitle,
    documents,
    selectedDocumentTabId,
    terminalTabs,
    selectedTerminalTabId,
    onOpenConversation,
    onNewConversation,
    onSelectDocument,
    onSelectTerminalTab,
    onSelectConversation,
  } = options;
  const [items, setItems] = useState<ConversationListItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState<LoadingState>('idle');
  const [loadError, setLoadError] = useState(false);
  const [selectionError, setSelectionError] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const generationRef = useRef(0);

  useEffect(() => {
    const generation = ++generationRef.current;
    if (!open || !threadId) {
      setItems([]);
      setNextCursor(null);
      setLoading('idle');
      setLoadError(false);
      setSelectionError(false);
      return;
    }

    setItems([]);
    setNextCursor(null);
    setLoading('first');
    setLoadError(false);
    setSelectionError(false);
    void listHarnessConversationPage(threadId, null, CONVERSATION_PAGE_SIZE)
      .then((page) => {
        if (generation !== generationRef.current) return;
        setItems(page.items);
        setNextCursor(page.nextCursor);
      })
      .catch(() => {
        if (generation === generationRef.current) setLoadError(true);
      })
      .finally(() => {
        if (generation === generationRef.current) setLoading('idle');
      });

    return () => {
      if (generation === generationRef.current) generationRef.current += 1;
    };
  }, [open, threadId]);

  if (!threadId) return null;

  // A chosen document owns the whole control: no conversation row may also
  // claim to be where the next message goes.
  const selectedDocument = documents.find((document) => document.tabId === selectedDocumentTabId) ?? null;
  const selectedTerminal = terminalTabs.find((terminal) => terminal.tabId === selectedTerminalTabId) ?? null;
  const conversationSelected = selectedDocument === null && selectedTerminal === null;
  const selectedTitle = selectedDocument?.title ?? selectedTerminal?.title ?? activeConversationTitle;
  const newConversationTitle = conversationSelected && activeConversationId === null
    ? activeConversationTitle
    : 'New conversation';
  const activeIsLoaded = activeConversationId !== null
    && items.some((item) => item.conversationId === activeConversationId);

  const retryFirstPage = (): void => {
    // Closing and reopening is not required to recover from a transient list
    // failure. Bumping the generation makes the previous request inert first.
    const generation = ++generationRef.current;
    setItems([]);
    setNextCursor(null);
    setLoading('first');
    setLoadError(false);
    void listHarnessConversationPage(threadId, null, CONVERSATION_PAGE_SIZE)
      .then((page) => {
        if (generation !== generationRef.current) return;
        setItems(page.items);
        setNextCursor(page.nextCursor);
      })
      .catch(() => {
        if (generation === generationRef.current) setLoadError(true);
      })
      .finally(() => {
        if (generation === generationRef.current) setLoading('idle');
      });
  };

  const loadMore = (): void => {
    if (!nextCursor || loading !== 'idle') return;
    const cursor = nextCursor;
    const generation = generationRef.current;
    setLoading('more');
    setLoadError(false);
    void listHarnessConversationPage(threadId, cursor, CONVERSATION_PAGE_SIZE)
      .then((page) => {
        if (generation !== generationRef.current) return;
        setItems((current) => mergeAppend(current, page.items));
        setNextCursor(page.nextCursor);
      })
      .catch(() => {
        if (generation === generationRef.current) setLoadError(true);
      })
      .finally(() => {
        if (generation === generationRef.current) setLoading('idle');
      });
  };

  const selectConversation = async (item: ConversationListItem): Promise<void> => {
    if (openingId) return;
    setOpeningId(item.conversationId);
    setSelectionError(false);
    onOpeningChange?.(true);
    try {
      if (await onOpenConversation(item)) onOpenChange(false);
      else setSelectionError(true);
    } finally {
      setOpeningId(null);
      onOpeningChange?.(false);
    }
  };

  return (
    <div className="relative min-w-0 shrink">
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        className="flex h-6 min-w-0 max-w-[176px] items-center gap-1 rounded-sm px-1.5 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Send to ${selectedTitle}`}
        title={selectedTitle}
      >
        <span className="shrink-0 text-muted-foreground">Send to</span>
        <span className="min-w-0 flex-1 truncate">{selectedTitle}</span>
        <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Destinations"
          className="absolute bottom-[calc(100%+6px)] right-0 z-40 flex max-h-[288px] w-[280px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-card border border-border-strong bg-card"
        >
          <div className="min-h-0 overflow-y-auto p-1">
            {/* Headings appear only alongside documents: with conversations
                alone there is nothing to tell apart. */}
            {documents.length > 0 && (
              /* Grouped rather than merely captioned: a heading a screen reader
                 skips would leave the two kinds of destination indistinguishable. */
              <div role="group" aria-label="Documents">
                <p aria-hidden="true" className="px-2 pb-0.5 pt-1 type-micro text-muted-foreground">Documents</p>
                {documents.map((document) => {
                  const selected = document.tabId === selectedDocumentTabId;
                  return (
                    <button
                      key={document.tabId}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSelectDocument(document.tabId);
                        onOpenChange(false);
                      }}
                      title={document.title}
                      className={optionClassName(selected)}
                    >
                      <Icon icon={DocumentGlyph} size="xsm" color="secondary" />
                      <span className="min-w-0 flex-1 truncate">{document.title}</span>
                      {selected && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
                    </button>
                  );
                })}
              </div>
            )}
            {terminalTabs.length > 0 && (
              <div role="group" aria-label="Terminal agents">
                <p aria-hidden="true" className="px-2 pb-0.5 pt-1.5 type-micro text-muted-foreground">Terminal agents</p>
                {terminalTabs.map((terminal) => {
                  const selected = terminal.tabId === selectedTerminalTabId;
                  return (
                    <button
                      key={terminal.tabId}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSelectTerminalTab(terminal.tabId);
                        onOpenChange(false);
                      }}
                      title={terminal.title}
                      className={optionClassName(selected)}
                    >
                      <HarnessIcon harnessId={terminal.icon} label="" />
                      <span className="min-w-0 flex-1 truncate">{terminal.title}</span>
                      {selected && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
                    </button>
                  );
                })}
              </div>
            )}
            {(documents.length > 0 || terminalTabs.length > 0) && (
              <p aria-hidden="true" className="px-2 pb-0.5 pt-1.5 type-micro text-muted-foreground">Conversations</p>
            )}
            <button
              type="button"
              role="option"
              aria-selected={conversationSelected && activeConversationId === null}
              onClick={() => {
                onNewConversation();
                onOpenChange(false);
              }}
              className={optionClassName(conversationSelected && activeConversationId === null)}
            >
              <Icon icon={NewGlyph} size="xsm" color="secondary" />
              <span className="min-w-0 flex-1 truncate">{newConversationTitle}</span>
              {conversationSelected && activeConversationId === null
                && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
            </button>

            {activeConversationId && !activeIsLoaded && (
              <button
                type="button"
                role="option"
                aria-selected={conversationSelected}
                onClick={() => {
                  // This conversation is already open, so choosing it only has
                  // to release a document that was chosen over it.
                  onSelectConversation();
                  onOpenChange(false);
                }}
                className={optionClassName(conversationSelected)}
              >
                <Icon icon={ConversationsGlyph} size="xsm" color="secondary" />
                <span className="min-w-0 flex-1 truncate">{activeConversationTitle}</span>
                {conversationSelected && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
              </button>
            )}

            {loading === 'first' ? (
              <LoadingIndicator label="Loading conversations" className="px-2 py-2 type-caption text-muted-foreground" />
            ) : loadError && items.length === 0 ? (
              <div className="px-2 py-2" role="status">
                <p className="type-caption text-muted-foreground">Couldn&apos;t load conversations.</p>
                <button
                  type="button"
                  onClick={retryFirstPage}
                  className="mt-1 rounded-sm px-1 py-0.5 type-button text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
                >
                  Try again
                </button>
              </div>
            ) : items.length === 0 ? (
              <p className="px-2 py-2 type-caption text-muted-foreground">No saved conversations yet</p>
            ) : (
              items.map((item) => {
                const selected = conversationSelected && item.conversationId === activeConversationId;
                const selecting = openingId === item.conversationId;
                return (
                  <button
                    key={item.conversationId}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={openingId !== null}
                    onClick={() => void selectConversation(item)}
                    title={item.title}
                    className={optionClassName(selected)}
                  >
                    {item.agentId
                      ? <HarnessIcon harnessId={item.agentId} label="" />
                      : <Icon icon={ConversationsGlyph} size="xsm" color="secondary" />}
                    <span className="min-w-0 flex-1 truncate">{item.title}</span>
                    {selecting ? (
                      <LoadingIndicator
                        size="sm"
                        label="Opening conversation"
                        visuallyHidden
                        className="shrink-0"
                      />
                    ) : selected ? (
                      <Icon icon={CheckGlyph} size="xsm" color="inherit" />
                    ) : null}
                  </button>
                );
              })
            )}

            {selectionError && (
              <p className="px-2 py-1.5 type-caption text-danger" role="status">
                Couldn&apos;t open this conversation. Try again.
              </p>
            )}
            {loadError && items.length > 0 && (
              <button
                type="button"
                onClick={loadMore}
                disabled={loading !== 'idle' || !nextCursor}
                className="flex h-8 w-full items-center rounded-sm px-2 text-left type-button text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted disabled:cursor-wait disabled:opacity-60"
              >
                Try again
              </button>
            )}
            {loading === 'more' && (
              <LoadingIndicator label="Loading more conversations" className="px-2 py-1.5 type-caption text-muted-foreground" />
            )}
            {!loadError && loading !== 'more' && nextCursor && (
              <button
                type="button"
                onClick={loadMore}
                className="flex h-8 w-full items-center rounded-sm px-2 text-left type-button text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
              >
                Load more conversations
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function optionClassName(selected: boolean): string {
  return (
    'flex w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted disabled:cursor-wait disabled:opacity-60 ' +
    'h-10 ' +
    (selected ? 'bg-accent' : '')
  );
}
