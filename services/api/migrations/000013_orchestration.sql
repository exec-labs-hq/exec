-- +goose Up

-- Orchestration configuration, as organization-owned AUTHORITATIVE state.
--
-- Unlike Loops and Plans, this is not a lagging projection of something a Mac
-- decided. Delegation settings, roles, and skills belong to a team, not to one
-- laptop: everyone in a workspace shares one set, edits are made here, and this
-- is the source of truth. The desktop reads and writes them through the API the
-- same way it reads and writes organization membership.
--
-- Deliberately absent: anything about a running worker. A worker is one coding
-- agent executing on one person's machine; its runs, attempts, and worktree
-- lease live in that machine's local SQLite and are never described to the
-- organization here.

CREATE TABLE orchestration_settings (
    organization_id             text PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    max_active_workers          integer NOT NULL CHECK (max_active_workers BETWEEN 1 AND 8),
    max_active_mutation_workers integer NOT NULL CHECK (max_active_mutation_workers BETWEEN 1 AND 2),
    open_tabs_in_background     boolean NOT NULL,
    delegation_enabled          boolean NOT NULL,
    updated_at                  timestamptz NOT NULL DEFAULT now()
);

-- A skill a person authored: named instructions a role can reference and the
-- desktop can publish as a plain SKILL.md into the compatible local agent
-- locations. Shared across the workspace, so a skill one teammate writes is the
-- team's.
CREATE TABLE orchestration_skills (
    id              text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
    slug            text NOT NULL CHECK (length(slug) BETWEEN 1 AND 60),
    body            text NOT NULL CHECK (length(body) <= 32768),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, slug),
    -- A composite target so a role in one organization cannot reference a skill
    -- in another, proven in the schema rather than in a query.
    UNIQUE (organization_id, id)
);

CREATE INDEX orchestration_skills_org_idx
    ON orchestration_skills(organization_id, name);

-- A role is a job description plus an ordered route of coding agents that may do
-- it. Built-in roles are seeded per organization on first read, then belong to
-- the team: a later release never rewrites an edited one. A role may reference
-- one authored skill, whose body is delivered to the worker ahead of its task.
CREATE TABLE orchestration_roles (
    id                  text PRIMARY KEY,
    organization_id     text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    built_in            boolean NOT NULL,
    slug                text NOT NULL CHECK (length(slug) BETWEEN 1 AND 40),
    name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
    summary             text NOT NULL CHECK (length(summary) <= 240),
    instructions        text NOT NULL CHECK (length(instructions) <= 8000),
    mutation_capability text NOT NULL CHECK (mutation_capability IN ('read_only', 'mutating')),
    planner_capability  boolean NOT NULL,
    skill_id            text,
    skill_org_id        text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, slug),
    UNIQUE (organization_id, id),
    -- A referenced skill must exist and belong to the same organization. Setting
    -- skill_org_id equal to organization_id (enforced by the app) makes this FK
    -- also prove the tenant match. Deleting a skill nulls the reference rather
    -- than deleting roles that used it.
    CONSTRAINT orchestration_roles_skill_same_org CHECK (
        (skill_id IS NULL AND skill_org_id IS NULL)
        OR (skill_id IS NOT NULL AND skill_org_id = organization_id)
    ),
    FOREIGN KEY (skill_org_id, skill_id)
        REFERENCES orchestration_skills(organization_id, id) ON DELETE SET NULL
);

CREATE INDEX orchestration_roles_org_idx
    ON orchestration_roles(organization_id, built_in DESC, name);

-- The ordered fallback route. Position 0 is what the desktop tries first; a
-- later position is only reached when an earlier candidate cannot start safely,
-- before a worker could have touched the worktree.
CREATE TABLE orchestration_role_candidates (
    role_id        text NOT NULL REFERENCES orchestration_roles(id) ON DELETE CASCADE,
    position       integer NOT NULL CHECK (position >= 0 AND position < 8),
    interface_mode text NOT NULL CHECK (interface_mode IN ('managed', 'terminal')),
    harness_id     text NOT NULL CHECK (length(harness_id) BETWEEN 1 AND 64),
    model_id       text,
    PRIMARY KEY (role_id, position)
);

-- +goose Down

DROP TABLE IF EXISTS orchestration_role_candidates;
DROP TABLE IF EXISTS orchestration_roles;
DROP TABLE IF EXISTS orchestration_skills;
DROP TABLE IF EXISTS orchestration_settings;
