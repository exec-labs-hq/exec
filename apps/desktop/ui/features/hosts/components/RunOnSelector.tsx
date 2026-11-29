import { Icon } from '@astryxdesign/core/Icon';
import { useEffect, useId, useRef, useState } from 'react';
import {
  CheckGlyph,
  ChevronDownGlyph,
  LaptopGlyph,
  NewGlyph,
} from '../../../components/icons/index.js';
import {
  LOCAL_HOST_ID,
  useSshHosts,
  type HostOption,
} from '../../../entities/ssh-host/public.js';
import { hostStatePresentation, resolveHostId } from '../model/presentation.js';
import { ConnectSshHostModal } from './ConnectSshHostModal.js';

export interface RunOnSelectorProps {
  value: string;
  onChange: (hostId: string) => void;
  disabled?: boolean;
  allowConnectNew?: boolean;
  compact?: boolean;
  label?: string;
}

export function RunOnSelector({
  value,
  onChange,
  disabled = false,
  allowConnectNew = true,
  compact = false,
  label,
}: RunOnSelectorProps): React.JSX.Element {
  const { options, refresh } = useSshHosts();
  const [open, setOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const buttonId = useId();
  const listId = useId();

  const selectedId = resolveHostId(value);
  const fallbackOption: HostOption = {
    id: selectedId,
    label: selectedId === LOCAL_HOST_ID ? 'This Mac' : 'SSH host',
    detail: selectedId === LOCAL_HOST_ID ? 'Mac' : 'Offline',
    connected: selectedId === LOCAL_HOST_ID,
    isLocal: selectedId === LOCAL_HOST_ID,
    state: selectedId === LOCAL_HOST_ID ? 'connected' : 'disconnected',
  };
  const current = options.find((item) => item.id === selectedId) ?? fallbackOption;
  const currentPresentation = current.isLocal
    ? { label: 'Ready', dotClass: 'bg-success', online: true }
    : hostStatePresentation(current.host?.state);
  const accessibleLabel = label ?? 'Run on';

  const closeMenu = (restoreFocus: boolean): void => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const selected = containerRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    const first = containerRef.current?.querySelector<HTMLElement>('[role="option"]');
    (selected ?? first)?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const doc = containerRef.current?.ownerDocument ?? document;
    const onPointerDown = (event: MouseEvent): void => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
      }
    };
    doc.addEventListener('mousedown', onPointerDown);
    doc.addEventListener('keydown', onKeyDown, true);
    return () => {
      doc.removeEventListener('mousedown', onPointerDown);
      doc.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return (
    <>
      <div
        ref={containerRef}
        className={compact ? 'relative inline-flex' : 'relative w-full'}
      >
        {!compact && label && (
          <label htmlFor={buttonId} className="mb-1.5 block type-caption font-medium text-foreground">
            {label}
          </label>
        )}
        <button
          id={buttonId}
          ref={triggerRef}
          type="button"
          aria-label={accessibleLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          disabled={disabled}
          onClick={() => setOpen((prev) => !prev)}
          className={
            compact
              ? 'inline-flex h-6 max-w-56 items-center gap-1.5 rounded-compact-control border border-border bg-card px-2 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'
              : 'flex h-7 w-full items-center justify-between gap-2 rounded-sm border border-border bg-card px-2.5 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'
          }
        >
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            <span className="shrink-0 text-muted-foreground">
              <Icon icon={LaptopGlyph} size="xsm" color="inherit" />
            </span>
            {!current.isLocal && (
              <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${currentPresentation.dotClass}`} />
            )}
            <span className="truncate">
              {compact ? `${accessibleLabel}: ${current.label}` : current.label}
            </span>
            {!compact && current.detail && (
              <span className="truncate type-hint normal-case tracking-normal text-muted-foreground">
                ({current.detail})
              </span>
            )}
          </span>
          <span className="shrink-0 text-muted-foreground">
            <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
          </span>
        </button>

        {open && (
          <div
            id={listId}
            role="listbox"
            aria-label={accessibleLabel}
            onKeyDown={(event) => {
              const items = Array.from(
                event.currentTarget.querySelectorAll<HTMLElement>('[data-host-item="true"]'),
              );
              if (items.length === 0) return;
              const idx = items.indexOf(document.activeElement as HTMLElement);
              const next =
                event.key === 'ArrowDown'
                  ? items[(idx + 1) % items.length]
                  : event.key === 'ArrowUp'
                    ? items[(idx - 1 + items.length) % items.length]
                    : event.key === 'Home'
                      ? items[0]
                      : event.key === 'End'
                        ? items.at(-1)
                        : undefined;
              if (!next) return;
              event.preventDefault();
              next.focus();
            }}
            className="absolute left-0 z-30 mt-1 min-w-64 w-full rounded-card border border-border-strong bg-floating-panel p-1 shadow-floating"
          >
            {options.map((option) => {
              const selected = option.id === selectedId;
              const status = option.isLocal
                ? null
                : hostStatePresentation(option.host?.state);
              return (
                <button
                  key={option.id}
                  type="button"
                  role="option"
                  data-host-item="true"
                  aria-selected={selected}
                  tabIndex={-1}
                  onClick={() => {
                    onChange(option.id);
                    closeMenu(true);
                  }}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-compact-control px-2 py-1.5 text-left type-caption outline-none transition-colors duration-(--duration-fast) focus-visible:ring-1 focus-visible:ring-ring ${
                    selected
                      ? 'bg-accent font-medium text-foreground'
                      : 'text-foreground interactive-surface'
                  }`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 truncate">
                      {status && (
                        <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${status.dotClass}`} />
                      )}
                      <span className="truncate">{option.label}</span>
                    </span>
                    <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">
                      {option.detail}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {status && (
                      <span className="type-hint normal-case tracking-normal text-muted-foreground">
                        {status.label}
                      </span>
                    )}
                    {selected && <Icon icon={CheckGlyph} size="xsm" color="primary" />}
                  </span>
                </button>
              );
            })}

            {allowConnectNew && (
              <>
                <div role="separator" className="my-1 h-px bg-border" />
                <button
                  type="button"
                  data-host-item="true"
                  tabIndex={-1}
                  onClick={() => {
                    setOpen(false);
                    setConnectOpen(true);
                  }}
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-compact-control px-2 py-1.5 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <Icon icon={NewGlyph} size="xsm" color="inherit" />
                  <span>Connect SSH host...</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <ConnectSshHostModal
        open={connectOpen}
        onClose={() => {
          setConnectOpen(false);
          triggerRef.current?.focus();
        }}
        onConnected={(connectedHost) => {
          void refresh();
          onChange(connectedHost.id);
          setConnectOpen(false);
        }}
      />
    </>
  );
}
