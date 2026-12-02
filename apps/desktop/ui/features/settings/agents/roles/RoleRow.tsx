import { Icon } from '@astryxdesign/core/Icon';

import { HarnessIcon } from '../../../agents/public.js';
import type { Role, RoleInput, SkillSummary } from '../../../orchestration/public.js';
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import { BuiltinRoleRouteEditor } from './BuiltinRoleRouteEditor.js';
import { RoleEditor } from './RoleEditor.js';
import {
  DRAFT_ROLE_ID,
  hasAvailableCompatibleCandidate,
  normalizeRoleCandidate,
  type AvailableAgent,
} from './model.js';

interface RoleRowProps {
  role: Role;
  agents: AvailableAgent[];
  agentsLoaded?: boolean;
  skills: SkillSummary[];
  expanded: boolean;
  onToggle: () => void;
  onSave: (input: RoleInput) => Promise<void>;
  onDelete: (roleId: string) => Promise<void>;
  onReset?: (roleId: string) => Promise<void>;
}

/** Expandable worker role row that selects its immutable view or editable form. */
export function RoleRow({
  role,
  agents,
  agentsLoaded = false,
  skills,
  expanded,
  onToggle,
  onSave,
  onDelete,
  onReset,
}: RoleRowProps): React.JSX.Element {
  const isDraft = role.id === DRAFT_ROLE_ID;
  const shownHarnesses = Array.from(new Set(role.candidates.map((candidate) => normalizeRoleCandidate(candidate, agents).harnessId)));
  const agentUnavailable = agentsLoaded && role.candidates.length > 0 && !hasAvailableCompatibleCandidate(role, agents);
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-center gap-2 px-3.5 py-3 text-left outline-none transition-colors interactive-surface "
      >
        <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="truncate type-caption font-medium text-foreground">{role.name}</span>
            {role.builtIn && <span className="rounded-sm bg-muted px-1.5 py-0.5 type-hint normal-case tracking-normal text-muted-foreground">Built-in</span>}
            {role.builtIn && role.routeCustomized && !role.routeDegraded && (
              <span className="rounded-sm bg-muted px-1.5 py-0.5 type-hint normal-case tracking-normal text-foreground">Custom route</span>
            )}
            {role.builtIn && role.routeDegraded && (
              <span className="rounded-sm bg-warning/15 px-1.5 py-0.5 type-hint normal-case tracking-normal text-warning">Automatic (offline)</span>
            )}
          </span>
          {role.summary && <span className="mt-0.5 block truncate type-hint normal-case tracking-normal text-muted-foreground">{role.summary}</span>}
        </span>
        {agentUnavailable && (
          <span className="shrink-0 rounded-sm bg-warning/15 px-1.5 py-0.5 type-hint normal-case tracking-normal text-warning">Agent unavailable</span>
        )}
        {shownHarnesses.length > 0 ? (
          <span className="flex shrink-0 items-center gap-1 rounded-sm bg-muted/60 px-1.5 py-1">
            {shownHarnesses.slice(0, 4).map((harnessId) => <HarnessIcon key={harnessId} harnessId={harnessId} label="" size="sm" />)}
            {shownHarnesses.length > 4 && <span className="type-hint text-muted-foreground">+{shownHarnesses.length - 4}</span>}
          </span>
        ) : role.builtIn && <span className="shrink-0 type-hint normal-case tracking-normal text-muted-foreground">No agent assigned</span>}
      </button>
      {expanded && (role.builtIn ? (
        <BuiltinRoleRouteEditor role={role} agents={agents} onSave={onSave} onReset={onReset} />
      ) : (
        <RoleEditor role={role} agents={agents} skills={skills} isDraft={isDraft} onSave={onSave} onDelete={onDelete} />
      ))}
    </div>
  );
}
