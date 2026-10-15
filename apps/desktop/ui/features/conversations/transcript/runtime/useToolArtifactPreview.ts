import { useEffect, useMemo, useRef, useState } from 'react';
import { readHarnessArtifactRange } from '../../../../platform/tauri/harness/artifacts.js';
import type { ToolIoSection } from '../model/tool-presentation/io.js';
import { presentToolBlock } from '../model/tool-presentation/io.js';
import { toolResultEntries } from '../model/tool-presentation/entries.js';

/** Fill five preview lines with bounded reads. Full content belongs to the output tab. */
export function useToolArtifactPreview(section: ToolIoSection, open: boolean) {
  const entries = useMemo(() => toolResultEntries(section.blocks), [section]);
  const cache = useRef(new Map<string, string>());
  const [previews, setPreviews] = useState<ReadonlyMap<string, string>>(new Map());
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!open) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      let lines = 0;
      let reads = 0;
      for (const { full } of entries) {
        if (lines >= 5 || reads >= 5) break;
        let text = presentToolBlock(full).body ?? '';
        if (full.storage.kind === 'artifact') {
          const id = full.storage.artifactId;
          const cached = cache.current.get(id);
          if (cached !== undefined) text = cached;
          else {
            reads += 1;
            try {
              const range = await readHarnessArtifactRange(id, 0, 64 * 1024);
              if (cancelled) return;
              const bytes = Uint8Array.from(atob(range.dataBase64), (character) => character.charCodeAt(0));
              text = new TextDecoder().decode(bytes, { stream: range.byteCount < range.totalBytes });
              cache.current.set(id, text);
              setPreviews(new Map(cache.current));
            } catch {
              // Keep a recorded preview; the full viewer provides retry for unavailable results.
            }
          }
        }
        if (cancelled) return;
        if (text) lines += text.split('\n', 5).length + (lines > 0 ? 1 : 0);
      }
    })().finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [entries, open]);
  return { previews, loading };
}
