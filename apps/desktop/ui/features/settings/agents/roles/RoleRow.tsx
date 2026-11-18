import { Icon } from '@astryxdesign/core/Icon';

import { HarnessIcon } from '../../../agents/public.js';
import type { Role, RoleInput, SkillSummary } from '../../../orchestration/public.js';
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import { BuiltinRoleRouteEditor } from './BuiltinRoleRouteEditor.js';
import { RoleEditor } from './RoleEditor.js';
import { DRAFT_ROLE_ID, normalizeRoleCandidate, type AvailableAgent } from './model.js';

interface RoleRowProps {
  role: Role;
  agents: AvailableAgent[];
  skills: SkillSummary[];
  expanded: boolean;
  onToggle: () => void;
  onSave: (input: RoleInput) => Promise<void>;
  onDelete: (roleId: string) => Promise<void>;
}

/** Expandable worker role row that selects its immutable view or editable form. */
export function RoleRow({ role, agents, skills, expanded, onToggle, onSave, onDelete }: RoleRowProps): React.JSX.Element {
  const isDraft = role.id === DRAFT_ROLE_ID;
  const shownHarnesses = Array.from(new Set(role.candidates.map((candidate) => normalizeRoleCandidate(candidate, agents).harnessId)));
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
          <span className="flex items-center gap-2">
            <span className="truncate type-caption font-medium text-foreground">{role.name}</span>
            {role.builtIn && <span className="rounded-sm bg-muted px-1.5 py-0.5 type-hint normal-case tracking-normal text-muted-foreground">Built-in</span>}
          </span>
          {role.summary && <span className="mt-0.5 block truncate type-hint normal-case tracking-normal text-muted-foreground">{role.summary}</span>}
        </span>
        {shownHarnesses.length > 0 && (
          <span className="flex shrink-0 items-center gap-1 rounded-sm bg-muted/60 px-1.5 py-1">
            {shownHarnesses.slice(0, 4).map((harnessId) => <HarnessIcon key={harnessId} harnessId={harnessId} label="" size="sm" />)}
            {shownHarnesses.length > 4 && <span className="type-hint text-muted-foreground">+{shownHarnesses.length - 4}</span>}
          </span>
        )}
      </button>
      {expanded && (role.builtIn ? (
        <BuiltinRoleRouteEditor role={role} agents={agents} onSave={onSave} />
      ) : (
        <RoleEditor role={role} agents={agents} skills={skills} isDraft={isDraft} onSave={onSave} onDelete={onDelete} />
      ))}
    </div>
  );
}
