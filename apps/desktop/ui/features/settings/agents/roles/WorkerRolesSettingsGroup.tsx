import { Icon } from '@astryxdesign/core/Icon';
import { useId, useState } from 'react';

import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import type { Role } from '../../../orchestration/public.js';
import { SettingsButton, SettingsError, SettingsGroup } from '../../primitives/public.js';
import { RoleRow } from './RoleRow.js';
import { hasAvailableCompatibleCandidate } from './model.js';
import { useWorkerRolesState } from './useWorkerRolesState.js';

const INITIAL_BUILTIN_ROLES = 4;

/** Agent Settings group for product-default and your own worker roles. */
export function WorkerRolesSettingsGroup({ reloadKey = 0 }: { reloadKey?: number } = {}): React.JSX.Element {
  const state = useWorkerRolesState(reloadKey);
  const [showMore, setShowMore] = useState(false);
  const moreRolesId = useId();

  const builtin = state.roles.filter((role) => role.builtIn);
  const more = builtin.slice(INITIAL_BUILTIN_ROLES);
  const hiddenAttention = more.filter(
    (role) => role.candidates.length === 0 || (state.agentsLoaded && !hasAvailableCompatibleCandidate(role, state.agents)),
  ).length;
  const moreLabel = `Show ${more.length} more ${more.length === 1 ? 'role' : 'roles'}${hiddenAttention > 0 ? ` (${hiddenAttention} ${hiddenAttention === 1 ? 'needs' : 'need'} attention)` : ''}`;

  const renderRole = (role: Role): React.JSX.Element => (
    <RoleRow
      key={role.id}
      role={role}
      agents={state.agents}
      agentsLoaded={state.agentsLoaded}
      skills={state.skills}
      expanded={state.expandedRoleId === role.id}
      onToggle={() => state.setExpandedRoleId((current) => (current === role.id ? null : role.id))}
      onSave={state.saveRole}
      onDelete={state.deleteRole}
      onReset={state.resetBuiltinRoute}
    />
  );

  return (
    <>
      {state.error && <SettingsError title="Couldn't update worker role" message={state.error} onDismiss={() => state.setError(null)} />}
      {state.loadMessage && (
        <SettingsError
          title="Couldn't load worker role settings"
          message={state.loadMessage}
          action={{ label: 'Try again', onClick: state.retryRoles }}
        />
      )}
      <SettingsGroup title="Worker roles" labelledBy="roles-heading" overflowVisible={true} action={<SettingsButton label="New worker role" variant="quiet" onClick={state.openDraft} />}>
        {state.roles.length === 0 ? (
          state.rolesUnavailable || state.userRolesUnavailable ? (
            <div className="flex items-center justify-between gap-3 px-3.5 py-4">
              <div>
                <p className="type-caption font-medium text-foreground">Worker roles aren't available right now.</p>
                <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">Try loading your worker roles again.</p>
              </div>
              <SettingsButton label="Try again" onClick={state.retryRoles} />
            </div>
          ) : (
            <div className="px-3.5 py-4"><p className="type-caption font-medium text-foreground">No worker roles yet.</p><p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">Create a worker role to give a delegated worker a job and an ordered list of coding agents.</p></div>
          )
        ) : (
          <>
            {builtin.slice(0, INITIAL_BUILTIN_ROLES).map(renderRole)}
            {more.length > 0 && (
              <div className="divide-rows">
                <button type="button" aria-expanded={showMore} aria-controls={moreRolesId}
                  className="flex w-full items-center gap-2 px-3.5 py-2 text-left type-caption text-muted-foreground interactive-surface"
                  onClick={() => setShowMore((shown) => !shown)}>
                  <Icon icon={showMore ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
                  {showMore ? 'Show fewer roles' : moreLabel}
                </button>
                <div id={moreRolesId} hidden={!showMore} className="divide-rows">
                  {more.map(renderRole)}
                </div>
              </div>
            )}
            {state.roles.filter((role) => !role.builtIn).map(renderRole)}
          </>
        )}
      </SettingsGroup>
    </>
  );
}
