/**
 * Core orchestration Settings, Role, and Skill renderer contracts.
 */

export type MutationCapability = 'read_only' | 'mutating';
export type InterfaceMode = 'managed' | 'terminal';

export interface OrchestrationSettings {
  openTabsInBackground: boolean;
  delegationEnabled: boolean;
  rsiSwarmEnabled?: boolean;
}

export interface RoleCandidate {
  position: number;
  interfaceMode: InterfaceMode;
  harnessId: string;
  modelId: string | null;
  modelEffort?: string | null;
}

export interface Role {
  id: string;
  builtIn: boolean;
  slug: string;
  name: string;
  summary: string;
  instructions: string;
  mutationCapability: MutationCapability;
  plannerCapability: boolean;
  canDelegate?: boolean;
  skillId: string | null;
  candidates: RoleCandidate[];
  routeCustomized?: boolean;
  routeDegraded?: boolean;
}

export interface RoleInput {
  id: string | null;
  name: string;
  summary: string;
  instructions: string;
  mutationCapability: MutationCapability;
  plannerCapability: boolean;
  canDelegate?: boolean;
  skillId: string | null;
  clientRequestId?: string | null;
  candidates: Array<Omit<RoleCandidate, 'position'>>;
}

export interface Skill {
  id: string;
  name: string;
  slug: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface SkillInput {
  id: string | null;
  name: string;
  body: string;
}

export interface SkillInstallation {
  destination: string;
  skillName: string;
  state: 'installed' | 'conflict' | 'unavailable';
  conflictDetail: string | null;
  observedAtMs: number;
}

export interface DiscoveredSkill {
  name: string;
  label: string;
  description: string;
  sources: string[];
  scope: 'builtin' | 'workspace' | 'global';
  path?: string;
}

export interface SkillFileEntry {
  /** Forward-slash path relative to the skill folder. */
  path: string;
  size: number;
}
