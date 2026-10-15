import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { OutputWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { readHarnessArtifactRange } from '../../../../platform/tauri/harness/artifacts.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';

const RANGE_BYTES = 64 * 1024;

/** One document may contain several genuine result parts. Read at most one artifact range per action. */
export function useOutputContent(tab: OutputWorkspaceTab) {
  const sources = useMemo(() => tab.parts ?? [{ body: tab.body, artifactId: tab.artifactId }],
    [tab.parts, tab.body, tab.artifactId]);
  const [state, setState] = useState({ body: null as string | null, loading: false, complete: false, error: null as string | null });
  const generation = useRef(0);
  const cursor = useRef({ index: 0, offset: 0 });
  const body = useRef<string | null>(null);
  const decoder = useRef(new TextDecoder());
  const busy = useRef<symbol | null>(null);
  const hasArtifacts = sources.some((source) => source.artifactId !== null);

  const loadMore = useCallback(async () => {
    if (busy.current !== null || cursor.current.index >= sources.length) return;
    const ticket = Symbol();
    const captured = generation.current;
    busy.current = ticket;
    setState((current) => ({ ...current, loading: true, error: null }));
    let text = body.current;
    let { index, offset } = cursor.current;
    const append = (part: string, newSource: boolean) => {
      text = (text ?? '') + (newSource && text !== null ? '\n\n' : '') + part;
    };
    const inlineParts = () => {
      while (index < sources.length && sources[index]!.artifactId === null) {
        const part = sources[index]!.body;
        if (part !== null) append(part, true);
        index += 1;
        offset = 0;
      }
    };
    try {
      inlineParts();
      if (index < sources.length) {
        const artifactId = sources[index]!.artifactId!;
        const range = await readHarnessArtifactRange(artifactId, offset, RANGE_BYTES);
        if (captured !== generation.current) return;
        const nextOffset = range.offset + range.byteCount;
        if (range.offset !== offset || (range.byteCount === 0 && nextOffset < range.totalBytes)) {
          throw new Error('The saved output could not be read. Try again.');
        }
        const complete = nextOffset >= range.totalBytes;
        const bytes = Uint8Array.from(atob(range.dataBase64), (character) => character.charCodeAt(0));
        append(decoder.current.decode(bytes, { stream: !complete }), offset === 0);
        offset = nextOffset;
        if (complete) {
          decoder.current = new TextDecoder();
          index += 1;
          offset = 0;
          inlineParts();
        }
      }
      if (captured !== generation.current) return;
      cursor.current = { index, offset };
      body.current = text;
      setState({ body: text, loading: false, complete: index >= sources.length, error: null });
    } catch (cause: unknown) {
      if (captured === generation.current) setState((current) => ({ ...current, loading: false, error: errorMessage(cause) }));
    } finally {
      if (busy.current === ticket) busy.current = null;
    }
  }, [sources]);

  useEffect(() => {
    generation.current += 1;
    cursor.current = { index: 0, offset: 0 };
    body.current = null;
    decoder.current = new TextDecoder();
    busy.current = null;
    setState({ body: null, loading: false, complete: false, error: null });
    void loadMore();
    return () => { generation.current += 1; };
  }, [tab.id, loadMore]);

  return { ...state, hasArtifacts, loadMore };
}
