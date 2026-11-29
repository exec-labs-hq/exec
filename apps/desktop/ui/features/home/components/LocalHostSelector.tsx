import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Popover } from '@astryxdesign/core/Popover';

import { CheckGlyph, LaptopGlyph, NewGlyph } from '../../../components/icons/index.js';
import { LOCAL_HOST_ID, useSshHosts } from '../../../entities/ssh-host/public.js';
import { metrics } from '../../../platform/metrics/index.js';
import { ConnectSshHostModal } from '../../hosts/public.js';
import { getSharedHomeHostId, setSharedHomeHostId, useSharedHomeHostId } from '../model/home-host-selection.js';

export interface LocalHostSelectorProps {
  className?: string;
  defaultOpen?: boolean;
  selectedHostId?: string;
  onSelectHost?: (hostId: string) => void;
}

const ROW = 'flex min-h-7 w-full items-center gap-2 rounded-compact-control px-2 py-1.5 text-left type-caption text-foreground outline-none interactive-surface focus-visible:ring-2 focus-visible:ring-ring';

export function LocalHostSelector({
  className = '',
  defaultOpen = false,
  selectedHostId,
  onSelectHost,
}: LocalHostSelectorProps): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  const [connectOpen, setConnectOpen] = useState(false);
  const { localHostname, hosts, options, catalogStatus, refresh } = useSshHosts();
  const sharedHostId = useSharedHomeHostId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionsRef = useRef<HTMLDivElement | null>(null);
  const awaitingCatalog = useRef<{ hostId: string; hosts: typeof hosts } | null>(null);

  const selectedId = selectedHostId ?? sharedHostId;
  const isLocal = selectedId === LOCAL_HOST_ID;
  const activeOption = options.find(option => option.id === selectedId);
  const missing = !isLocal && !activeOption;

  useEffect(() => {
    if (catalogStatus !== 'ready') return;
    const awaiting = awaitingCatalog.current;
    if (awaiting?.hostId === selectedId && awaiting.hosts === hosts) return;
    awaitingCatalog.current = null;
    if (!missing) return;

    if (selectedHostId === undefined) {
      if (getSharedHomeHostId() !== selectedId) return;
      setSharedHomeHostId(LOCAL_HOST_ID);
    }
    onSelectHost?.(LOCAL_HOST_ID);
  }, [catalogStatus, hosts, missing, onSelectHost, selectedHostId, selectedId]);

  const selectHost = (hostId: string): void => {
    if (selectedHostId === undefined) setSharedHomeHostId(hostId);
    onSelectHost?.(hostId);
    if (hostId !== LOCAL_HOST_ID) metrics.inc('exec_ui_feature_used_total', { feature: 'hosts' });
    setOpen(false);
  };

  const handleOpenChange = (next: boolean): void => {
    setOpen(next);
    const trigger = triggerRef.current;
    if (!next && trigger && optionsRef.current?.contains(trigger.ownerDocument.activeElement)) {
      trigger.focus();
    }
  };

  const loading = catalogStatus === 'loading';
  const connected = isLocal || activeOption?.connected;
  const status = connected ? 'Connected' : missing ? (loading ? 'Loading' : 'Unavailable') : 'Offline';
  const dot = connected ? 'bg-success' : missing && loading ? 'bg-act' : 'bg-muted-foreground/50';
  const triggerLabel = isLocal
    ? `Local computer: ${localHostname}`
    : activeOption ? `SSH host: ${activeOption.label} (${status})` : `SSH host (${status})`;
  const content = (
    <div ref={optionsRef} className="p-1.5">
      <p className="px-2 pb-1 pt-0.5 type-hint normal-case tracking-normal text-muted-foreground">Run on</p>
      <div className="max-h-72 overflow-y-auto quiet-scrollbar">
        {options.map(option => (
          <button
            key={option.id}
            type="button"
            onClick={() => {
              selectHost(option.id);
              triggerRef.current?.focus();
            }}
            aria-current={option.id === selectedId ? 'true' : undefined}
            className={`${ROW} ${option.id === selectedId ? 'bg-muted' : ''}`}
          >
            <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${option.connected ? 'bg-success' : 'bg-muted-foreground/50'}`} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate font-semibold">{option.label}</span>
                {!option.connected && <span className="shrink-0 text-muted-foreground">Offline</span>}
              </span>
              <span className="block truncate text-muted-foreground">{option.detail}</span>
            </span>
            {option.id === selectedId && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
          </button>
        ))}
      </div>
      <div className="mt-1 border-t border-border pt-1">
        <button type="button" onClick={() => { setOpen(false); setConnectOpen(true); }} className={ROW}>
          <Icon icon={NewGlyph} size="xsm" color="inherit" />
          Connect SSH host
        </button>
      </div>
    </div>
  );

  return (
    <div className={`shrink-0 ${className}`}>
      <Popover
        label="Run on"
        isOpen={open}
        onOpenChange={handleOpenChange}
        width={280}
        content={content}
        className="overflow-hidden rounded-card"
        style={{ padding: 0 }}
      >
        {(trigger) => (
          <button
            {...trigger}
            ref={node => { trigger.ref(node); triggerRef.current = node; }}
            type="button"
            aria-label={triggerLabel}
            title={triggerLabel}
            className="flex h-6 items-center gap-1.5 rounded-compact-control border border-border-strong bg-card px-1.5 text-foreground outline-none interactive-surface focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dot}`} />
            <Icon icon={LaptopGlyph} size="xsm" color="inherit" />
            {!isLocal && <span className="max-w-28 truncate type-caption font-medium">{activeOption?.label ?? status}</span>}
          </button>
        )}
      </Popover>
      {connectOpen && (
        <ConnectSshHostModal
          open={connectOpen}
          onClose={() => { setConnectOpen(false); triggerRef.current?.focus(); }}
          onConnected={(host) => {
            awaitingCatalog.current = { hostId: host.id, hosts };
            void refresh();
            selectHost(host.id);
          }}
        />
      )}
    </div>
  );
}
