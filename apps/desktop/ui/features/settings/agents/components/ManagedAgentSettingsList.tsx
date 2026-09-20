import { Icon } from '@astryxdesign/core/Icon';

import { HarnessIcon } from '../../../agents/public.js';
import { AgentSettingsGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsInput,
  SettingsStatus,
} from '../../primitives/public.js';
import { SettingsRowSkeleton } from '../../../../components/skeletons/index.js';
import { readinessLabel, readinessTone, versionLine } from '../model/catalog.js';
import type { ManagedAgentSettings } from '../hooks/useManagedAgentSettings.js';

interface ManagedAgentSettingsListProps {
  state: ManagedAgentSettings;
}

/** Filterable managed-agent catalog, before an explicit detail selection. */
export function ManagedAgentSettingsList({ state }: ManagedAgentSettingsListProps): React.JSX.Element {
  const { error, filter, inventory, loading, refresh, selectAgent, setFilter, visibleInventory } = state;
  return (
    <>
      <SettingsHeader
        id="agents-heading"
        title="Agents"
        description="Choose how coding tools open in Exec."
        icon={AgentSettingsGlyph}
        actions={<SettingsButton label="Refresh" busy={loading} busyLabel="Refreshing" onClick={() => void refresh()} />}
      />
      {error && <SettingsError message={error} />}
      <div className="mt-3">
        <label className="sr-only" htmlFor="agent-filter">Filter agents</label>
        <SettingsInput id="agent-filter" type="search" value={filter} onChange={setFilter} placeholder="Filter agents" />
      </div>
      <SettingsGroup title="Managed agents" labelledBy="chat-agents-heading">
        {loading && inventory.length === 0 ? <SettingsRowSkeleton count={3} hasAvatar={true} /> : inventory.length === 0 ? (
          <SettingsEmpty title="No coding agents are available yet." description="Install a supported coding tool, then refresh this page." />
        ) : visibleInventory.length === 0 ? (
          <SettingsEmpty title={`No managed agents match "${filter}".`} description="Clear the filter to see every agent." />
        ) : visibleInventory.map((item) => (
          <button
            key={item.harnessId}
            type="button"
            onClick={() => selectAgent(item.harnessId)}
            className="group flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
          >
            <HarnessIcon harnessId={item.harnessId} label="" />
            <span className="min-w-0 flex-1">
              <span className="block truncate type-caption font-medium text-foreground">{item.displayName}</span>
              <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">{versionLine(item)}</span>
            </span>
            <SettingsStatus label={readinessLabel(item)} tone={readinessTone(item)} />
            <span aria-hidden="true" className="flex shrink-0 text-muted-foreground transition-[color,transform] duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
              <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
            </span>
          </button>
        ))}
      </SettingsGroup>
    </>
  );
}
