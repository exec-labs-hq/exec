import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { ArtifactsGlyph } from '../../../components/icons/index.js';
import { showErrorToast } from '../../../components/toast.js';
import type { TerminalArtifact, TerminalArtifactsPort } from '../model/artifacts.js';

const HOVER_CLOSE_DELAY_MS = 120;
const POPOVER_WIDTH = 264;

export interface TerminalArtifactsBadgeProps {
  readonly artifacts: readonly TerminalArtifact[];
  readonly port: TerminalArtifactsPort;
  readonly onRefresh: () => void;
}

/**
 * Sleek floating artifact pill for the terminal agent bottom-right corner.
 * Hover, focus, or click reveals a floating popover listing session artifacts (or Empty).
 */
export function TerminalArtifactsBadge({
  artifacts,
  port,
  onRefresh,
}: TerminalArtifactsBadgeProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);
  const panelId = useId();

  useEffect(() => () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const cancelClose = (): void => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const reveal = (): void => {
    cancelClose();
    setOpen(true);
  };
  const scheduleClose = (): void => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), HOVER_CLOSE_DELAY_MS);
  };

  const runAction = async (
    artifact: TerminalArtifact,
    work: () => Promise<string | undefined>,
    failure: string,
  ): Promise<void> => {
    setNotice(null);
    try {
      const text = await work();
      if (text) setNotice({ id: artifact.artifactId, text });
    } catch {
      showErrorToast(failure, `terminal-artifact:${artifact.artifactId}`);
    }
  };

  const label =
    artifacts.length === 0
      ? 'No artifacts'
      : `${artifacts.length} ${artifacts.length === 1 ? 'artifact' : 'artifacts'}`;
  const rect = open && triggerRef.current ? triggerRef.current.getBoundingClientRect() : null;
  const left = rect
    ? Math.max(8, Math.min(rect.right - POPOVER_WIDTH, window.innerWidth - POPOVER_WIDTH - 8))
    : 8;
  const bottom = rect ? Math.max(8, window.innerHeight - rect.top + 6) : 44;

  return (
    <>
      <Tooltip content={label} hasHoverIndication={false}>
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-label={label}
          onMouseEnter={reveal}
          onMouseLeave={scheduleClose}
          onFocus={reveal}
          onBlur={scheduleClose}
          onClick={(event) => {
            event.stopPropagation();
            if (open) setOpen(false);
            else reveal();
          }}
          className="flex h-6 shrink-0 items-center gap-1.5 rounded-pill pl-2 pr-1.5 text-[11px] font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={ArtifactsGlyph} size="xsm" color="inherit" />
          <span className="flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium tabular-nums text-primary-foreground">
            {artifacts.length}
          </span>
        </button>
      </Tooltip>
      {open && createPortal(
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label="Session artifacts"
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          style={{ bottom: `${bottom}px`, left: `${left}px` }}
          className="fixed z-50 flex w-[264px] flex-col gap-0.5 rounded-card border border-border bg-popover p-1 text-popover-foreground shadow-floating animate-in fade-in zoom-in-95 duration-(--duration-fast)"
        >
          <div className="flex items-center justify-between border-b border-border/50 px-2 py-1 text-[10.5px] font-medium text-muted-foreground">
            <span>Artifacts</span>
            <span className="rounded-pill bg-muted/60 px-1.5 py-0.2 font-mono text-[9.5px] tabular-nums text-muted-foreground">
              {artifacts.length}
            </span>
          </div>
          {artifacts.length === 0 ? (
            <div className="px-2 py-3 text-center text-[11px] text-muted-foreground">
              Empty
            </div>
          ) : (
            <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto pt-0.5">
              {artifacts.map((artifact) => (
                <div
                  key={artifact.artifactId}
                  className="flex flex-col gap-1 rounded-sm px-2 py-1 transition-colors duration-(--duration-fast) hover:bg-muted/40"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-muted/70 text-foreground/80">
                      <Icon icon={ArtifactsGlyph} size="xsm" color="inherit" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[11px] font-medium leading-tight text-foreground">{artifact.title}</span>
                      <span className="truncate text-[9.5px] leading-tight text-muted-foreground">
                        {artifact.draft ? 'Draft' : 'Saved'}
                      </span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      {artifact.draft && (
                        <button
                          type="button"
                          onClick={() => void runAction(
                            artifact,
                            async () => {
                              const outcome = await port.save(artifact);
                              if (outcome === 'saved') onRefresh();
                              return outcome === 'needs-name' ? 'Name it in the artifact tab to save.' : undefined;
                            },
                            'Could not save this artifact. Try again.',
                          )}
                          className="inline-flex h-5 items-center justify-center rounded-sm border border-border/70 bg-transparent px-2 text-[10.5px] font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
                        >
                          Save
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void runAction(
                          artifact,
                          async () => {
                            await port.open(artifact);
                            setOpen(false);
                            return undefined;
                          },
                          'Could not open this artifact. Try again.',
                        )}
                        className="inline-flex h-5 items-center justify-center rounded-sm border border-border/80 bg-muted/70 px-2 text-[10.5px] font-medium text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/70"
                      >
                        Open
                      </button>
                    </div>
                  </div>
                  {notice?.id === artifact.artifactId && (
                    <p role="status" className="text-[10px] text-muted-foreground">{notice.text}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
