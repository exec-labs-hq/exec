import type { OutputOpenRequest } from '../../../../entities/workspace-tab/model/output-content.js';
import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';

import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';
import { showErrorToast } from '../../../../components/toast.js';
import { getHarnessItemArtifacts } from '../../../../platform/tauri/harness/artifacts.js';
import { respondToHarnessRequest } from '../../../../platform/tauri/harness/sessions.js';
import { readWorkspaceFile } from '../../../../platform/tauri/files/content.js';

export interface TranscriptAttachment {
  name: string;
  path?: string;
  isPastedText: boolean;
}

export type TranscriptOutput = OutputOpenRequest;

interface TranscriptActionsOptions {
  conversationId: string;
  onOpenOutput?: (input: TranscriptOutput) => void;
  onReconnect?: () => Promise<void>;
  setIncompleteTurns: Dispatch<SetStateAction<Set<string>>>;
  clearPersistenceFault: () => void;
  setError: Dispatch<SetStateAction<string | null>>;
  setState: Dispatch<SetStateAction<string>>;
  notifyStateChange: (state: string) => void;
}

interface TranscriptActions {
  answeredRequests: Set<string>;
  decisionError: string | null;
  reconnecting: boolean;
  openAttachment: (
    item: HarnessLedgerItem,
    attachments: readonly TranscriptAttachment[],
    attachmentIndex: number,
  ) => Promise<void>;
  reconnect: () => Promise<void>;
  respond: (nativeRequestId: string, response: Record<string, unknown>) => Promise<void>;
}

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** Owns transcript mutations that leave the renderer or ask the Harness Host to continue. */
export function useTranscriptActions({
  conversationId,
  onOpenOutput,
  onReconnect,
  setIncompleteTurns,
  clearPersistenceFault,
  setError,
  setState,
  notifyStateChange,
}: TranscriptActionsOptions): TranscriptActions {
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [answeredRequests, setAnsweredRequests] = useState<Set<string>>(() => new Set());
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    setDecisionError(null);
    setAnsweredRequests(new Set());
    setReconnecting(false);
  }, [conversationId]);

  const openAttachment = useCallback(async (
    item: HarnessLedgerItem,
    attachments: readonly TranscriptAttachment[],
    attachmentIndex: number,
  ): Promise<void> => {
    if (!onOpenOutput) return;
    const attachment = attachments[attachmentIndex];
    if (!attachment) return;
    const blockId = `attachment-${item.id}-${attachmentIndex}`;
    const title = attachment.name;
    let readFailed = false;
    if (attachment.path) {
      try {
        const file = await readWorkspaceFile(attachment.path);
        onOpenOutput({
          blockId,
          title,
          body: file.content,
          artifactId: null,
          mediaType: 'text/plain',
          byteCount: byteLength(file.content),
        });
        return;
      } catch {
        readFailed = true;
        // Fall through only to content attached to this same ledger item.
      }
    } else {
      try {
        const artifacts = await getHarnessItemArtifacts(item.id);
        const pastedOrdinal = attachments.slice(0, attachmentIndex)
          .filter((candidate) => candidate.isPastedText).length;
        const target = artifacts[pastedOrdinal];
        if (target) {
          onOpenOutput({
            blockId,
            title,
            body: null,
            artifactId: target.artifactId,
            mediaType: target.mediaType ?? 'text/plain',
            byteCount: target.byteCount,
          });
          return;
        }
      } catch {
        readFailed = true;
        // Fall through only to content attached to this same ledger item.
      }
    }
    for (const block of item.contentBlocks ?? []) {
      const output = outputForBlock(blockId, title, block);
      if (output) {
        onOpenOutput(output);
        return;
      }
    }
    if (readFailed) {
      showErrorToast("Couldn't open that attachment. Try again.", 'transcript:attachment');
      return;
    }
    onOpenOutput({ blockId, title, body: '', artifactId: null, mediaType: 'text/plain', byteCount: 0 });
  }, [onOpenOutput]);

  const reconnect = async (): Promise<void> => {
    if (!onReconnect || reconnecting) return;
    setReconnecting(true);
    try {
      await onReconnect();
      setIncompleteTurns(new Set());
      clearPersistenceFault();
      setError(null);
      setState('ready');
      notifyStateChange('ready');
    } catch {
      setError('Could not prepare this coding conversation. Try again.');
    } finally {
      setReconnecting(false);
    }
  };

  const respond = useCallback(async (nativeRequestId: string, response: Record<string, unknown>): Promise<void> => {
    setDecisionError(null);
    try {
      await respondToHarnessRequest(conversationId, nativeRequestId, response);
      setAnsweredRequests((current) => new Set(current).add(nativeRequestId));
    } catch {
      setDecisionError('Could not send your response. Try again.');
    }
  }, [conversationId]);

  return { answeredRequests, decisionError, reconnecting, openAttachment, reconnect, respond };
}

function outputForBlock(
  blockId: string,
  title: string,
  block: HarnessContentBlock,
): TranscriptOutput | null {
  if (block.storage.kind === 'inline_text') {
    return {
      blockId,
      title,
      body: block.storage.text,
      artifactId: null,
      mediaType: 'text/plain',
      byteCount: byteLength(block.storage.text),
    };
  }
  if (block.storage.kind === 'artifact') {
    return {
      blockId,
      title,
      body: null,
      artifactId: block.storage.artifactId,
      mediaType: block.mediaType ?? 'text/plain',
      byteCount: block.byteCount,
    };
  }
  return null;
}
