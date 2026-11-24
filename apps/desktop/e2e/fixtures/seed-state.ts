import dtoGoldens from '../contracts/dto-goldens.json' with { type: 'json' };
import type { ClerkFapiState } from './clerk-fapi.js';
import { createSeedMemoryNotes } from './seed-memory-notes.js';
import { MemoryProcessingFake } from '../host/memory-processing.js';
import type { SeededMemoryConflict } from '../host/memory-recovery.js';

/** Inline image so avatar rendering never makes a network request the fail-closed guard would flag. */
export const SEED_AVATAR_DATA_URI =
  'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="%23888"/></svg>';

export interface NativeClerkSessionState {
  token: string;
  expiresAt: number;
  generation: number;
  user: typeof dtoGoldens.PublicUser;
  activeOrganizationId: string | null;
  activeOrganizationRole: string | null;
}

export interface HostAuthState {
  transitionGeneration: number;
  oauthEpoch: number;
  pendingOAuthCallback: string | null;
  logoutPending: boolean;
  fapiHost: string | null;
  clientTokens: Map<string, string>;
  session: NativeClerkSessionState | null;
  storageReadError: boolean;
  storageSaveError: boolean;
}

export interface FileEntryRecord {
  name: string;
  path: string;
  kind: 'file' | 'folder';
  content: string;
  language: string;
  modifiedAt: number;
}

export interface E2eSeedOptions {
  signedIn?: boolean;
  bootstrapState?: 'ready' | 'organization_required' | 'organization_choice_required';
  organizationRole?: 'org:admin' | 'org:member';
  emptyWorkspace?: boolean;
}

export function createSeedState(options: E2eSeedOptions = {}) {
  const signedIn = options.signedIn ?? true;
  const role = options.organizationRole ?? 'org:admin';
  const bootstrapState = options.bootstrapState ?? 'ready';
  const nowMs = 1_760_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);

  const activeOrg = {
    ...structuredClone(dtoGoldens.OrganizationBootstrapPayload.active_organization),
    current_role: role,
    capabilities: role === 'org:admin'
      ? [...dtoGoldens.OrganizationBootstrapPayload.active_organization.capabilities]
      : ['organization.read', 'members.read', 'usage.read_self'] as typeof dtoGoldens.OrganizationBootstrapPayload.active_organization.capabilities,
  };
  const secondOrg = {
    ...structuredClone(activeOrg),
    id: 'org_beta456',
    name: 'Beta Labs',
    slug: 'beta-labs',
  };

  const fapi: ClerkFapiState = {
    signedIn,
    userId: dtoGoldens.PublicUser.id,
    email: dtoGoldens.PublicUser.email,
    firstName: dtoGoldens.PublicUser.given_name,
    lastName: dtoGoldens.PublicUser.family_name,
    fullName: dtoGoldens.PublicUser.display_name,
    avatarUrl: SEED_AVATAR_DATA_URI,
    sessionId: 'sess_e2e_1',
    clientToken: signedIn ? 'client_jwt_e2e_1' : '',
    activeOrganizationId: bootstrapState === 'ready' ? activeOrg.id : null,
    activeOrganizationRole: bootstrapState === 'ready' ? role : null,
    memberships: bootstrapState === 'organization_required'
      ? []
      : [
          { organizationId: activeOrg.id, name: activeOrg.name, slug: activeOrg.slug, role },
          { organizationId: secondOrg.id, name: secondOrg.name, slug: secondOrg.slug, role: 'org:member' },
        ],
    expectedNonce: 'nonce_e2e_1',
    offlineRevocationFailure: false,
    oauthStartFailure: false,
    tokenCounter: 1,
    updatedAtMs: nowMs,
  };

  const auth: HostAuthState = {
    transitionGeneration: 1,
    oauthEpoch: 0,
    pendingOAuthCallback: null,
    logoutPending: false,
    fapiHost: null,
    clientTokens: new Map(signedIn ? [['clerk.exec.test', 'client_jwt_e2e_1']] : []),
    session: null,
    storageReadError: false,
    storageSaveError: false,
  };

  const repoPath = '/workspace/exec-monorepo';
  const worktreePath = '/workspace/.exec-threads/repo-1/wt-main';
  const repositories = options.emptyWorkspace ? [] : [{
    id: 'repo-1',
    name: 'exec-monorepo',
    path: repoPath,
    baseBranch: 'main',
    origin: 'github.com/exec/exec-monorepo',
    color: 'var(--color-act)',
    createdAt: nowMs - 86_400_000,
    updatedAt: nowMs,
  }];
  const threads = options.emptyWorkspace ? [] : [
    {
      id: 'wt-main',
      repositoryId: 'repo-1',
      title: 'Playwright Integration',
      branch: 'wt-main',
      worktreePath,
      state: 'active' as const,
      archiveCommit: null,
      archivedAt: null,
      lastActive: nowMs,
      pinned: false,
      createdAt: nowMs - 3600_000,
      updatedAt: nowMs,
    },
    {
      id: 'wt-archived',
      repositoryId: 'repo-1',
      title: 'Archived Prototype',
      branch: 'wt-archived',
      worktreePath: '/workspace/.exec-threads/repo-1/wt-archived',
      state: 'archived' as const,
      archiveCommit: 'abc1234',
      archivedAt: nowSec - 7200,
      lastActive: nowMs - 7200_000,
      pinned: false,
      createdAt: nowMs - 86_400_000,
      updatedAt: nowMs - 7200_000,
    },
  ];

  const files = new Map<string, FileEntryRecord>([
    [`${worktreePath}/src`, { name: 'src', path: `${worktreePath}/src`, kind: 'folder', content: '', language: 'plaintext', modifiedAt: nowMs }],
    [`${worktreePath}/src/index.ts`, {
      name: 'index.ts', path: `${worktreePath}/src/index.ts`, kind: 'file', language: 'typescript', modifiedAt: nowMs,
      content: "export const APP_NAME = 'Exec Console';\nexport function greet(): string {\n  return APP_NAME;\n}\n",
    }],
    [`${worktreePath}/README.md`, {
      name: 'README.md', path: `${worktreePath}/README.md`, kind: 'file', language: 'markdown', modifiedAt: nowMs,
      content: '# Exec Monorepo\n\nDeterministic browser integration suite.\n',
    }],
    [`${worktreePath}/architecture.pdf`, {
      name: 'architecture.pdf', path: `${worktreePath}/architecture.pdf`, kind: 'file', language: 'plaintext', modifiedAt: nowMs,
      content: '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF',
    }],
    [`${worktreePath}/server.log`, {
      name: 'server.log', path: `${worktreePath}/server.log`, kind: 'file', language: 'plaintext', modifiedAt: nowMs,
      content: Array.from({ length: 120 }, (_, idx) => `[2026-10-16T12:00:${String(idx % 60).padStart(2, '0')}Z] INFO line_${idx + 1} request completed`).join('\n'),
    }],
  ]);

  return {
    nowMs,
    nowSec,
    fapi,
    auth,
    organizations: {
      state: bootstrapState,
      activeOrganization: bootstrapState === 'ready' ? activeOrg : null,
      memberships: bootstrapState === 'organization_required' ? [] : [activeOrg, secondOrg],
      pendingInvitations: [] as Array<{ id: string; organization_id: string; role: 'org:admin' | 'org:member'; created_at: number }>,
      suggestedName: 'Acme Engineering',
      members: [
        { user_id: fapi.userId, display_name: fapi.fullName, email: fapi.email, avatar_url: fapi.avatarUrl, role, joined_at: nowSec - 86_400 },
        { user_id: 'user_e2e_2', display_name: 'Grace Hopper', email: 'grace@exec.test', avatar_url: '', role: 'org:member' as const, joined_at: nowSec - 3600 },
      ],
      invitations: [
        { id: 'inv_1', email: 'alan@exec.test', role: 'org:member' as 'org:admin' | 'org:member', status: 'pending' as 'pending' | 'accepted' | 'revoked' | 'expired', created_at: nowSec - 1800, expires_at: nowSec + 86_400 },
      ],
      domains: [{ id: 'dom_1', name: 'exec.test', enrollment_mode: 'manual_invitation', verification_status: 'verified' }],
      mutations: new Map<string, { operation: { operation_id: string; status: 'pending' | 'succeeded' | 'failed' | 'reconciling' }; organization?: typeof activeOrg }>(),
    },
    workspace: {
      repositories,
      threads,
      files,
      gitChanges: [{ path: 'src/index.ts', status: 'M' as const, additions: 2, deletions: 1 }],
      gitBaseContent: "export const APP_NAME = 'Old Exec';\n",
      sharingStatuses: [] as Array<{ repositoryId: string; mode: string; policyId: string; effectiveAt: number }>,
      storageBytes: 42_000_000,
    },
    tasks: [
      {
        conversationId: 'task-conv-1',
        scopeId: 'task-scope-1', purpose: 'personal' as const,
        title: 'Investigate flaky CI timeout',
        harnessDisplayName: 'Codex',
        modelDisplayName: 'GPT-5.2 Codex',
        state: 'idle' as const,
        updatedAt: nowSec - 300,
        archivedAt: null as number | null,
      },
      {
        conversationId: 'task-conv-archived',
        scopeId: 'task-scope-archived', purpose: 'personal' as const,
        title: 'Old migration draft',
        harnessDisplayName: 'Codex',
        modelDisplayName: 'GPT-5.2 Codex',
        state: 'idle' as const,
        updatedAt: nowSec - 86_400,
        archivedAt: nowSec - 3600,
      },
    ],
    loops: {
      definitions: [structuredClone(dtoGoldens.LoopSummary)],
      runDetail: structuredClone(dtoGoldens.LoopRunDetail),
    },
    plans: {
      board: structuredClone(dtoGoldens.PlanBoardSnapshot),
      files: new Map<string, string>([
        ['EXE-1-audit-plan/plan.md', '---\nexec: plan/v1\nid: EXE-1\nkind: feature\nstatus: building\ntitle: Playwright Browser UI Integration\nsummary: End-to-end browser verification across desktop features.\nupdated: 2026-10-16T12:00:00Z\n---\n\n> Approved by human.\n\n## Steps\n\nVerify end-to-end browser flows.\n\n## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [x] C1 Boot auth harness\n- [ ] C2 Verify canvas sync\n'],
      ]),
    },
    reviews: {
      workspace: structuredClone(dtoGoldens.WorkspaceReviewSnapshot),
    },
    memory: {
      overview: structuredClone(dtoGoldens.MemoryOverview),
      notes: createSeedMemoryNotes(nowSec),
      /** When true the next note write fails with a stale-read conflict, then clears. */
      conflictOnNextWrite: false,
      recoveryConflicts: [] as SeededMemoryConflict[],
      candidateDetail: structuredClone(dtoGoldens.MemoryCandidateDetail),
      trajectoryDetail: structuredClone(dtoGoldens.TrajectoryDetail),
      /** The daemon's per-chat processing state; tests move chats along with `set`. */
      processing: new MemoryProcessingFake(),
    },
    orchestration: {
      threadRun: structuredClone(dtoGoldens.OrchestrationThreadContext),
      /** Changes whenever the worker hierarchy changes; stop confirmations must echo it. */
      treeVersion: 'tv-1',
      settings: { openTabsInBackground: true, delegationEnabled: true },
    },
    notifications: {
      summary: structuredClone(dtoGoldens.NotificationSummary),
      records: [structuredClone(dtoGoldens.NotificationRecord)],
      pendingActivationId: null as string | null,
    },
    usage: structuredClone(dtoGoldens.UsageReport),
  };
}

export type E2eSeedState = ReturnType<typeof createSeedState>;
