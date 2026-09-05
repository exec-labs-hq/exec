-- +goose Up

-- Cadence plans and their .exec index/collaboration layer.
--
-- Content truth lives on disk in a git-tracked .exec/ folder inside each plan's
-- own worktree. These tables are a LAGGING org-scoped index plus collaboration
-- store: they back the global Artifacts library, optional review, and drift, and
-- are never a projection source. Device-local facts (thread id, worktree path)
-- deliberately do NOT live here; they stay in the desktop's own SQLite ledger so
-- filesystem layout cannot leak to other org members.

-- Machine-independent repository identity for org visibility. A plan is shared
-- through (cloud repository + slug), never a local SQLite row id.
CREATE TABLE cloud_repositories (
    id text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    -- canonical_remote = git URL normalized SAFELY: credentials stripped, a
    -- trailing .git removed, SSH (git@host:owner/repo) and HTTPS folded to one
    -- provider-specific form, with ONLY scheme + host lowercased. Path/owner/repo
    -- case is preserved because paths are case-sensitive on many hosts, so
    -- lowercasing could merge two distinct repositories. Empty string means a
    -- local-only repository (origin='local'): usable solo, org share blocked.
    canonical_remote text NOT NULL DEFAULT '',
    origin text NOT NULL DEFAULT 'remote' CHECK (origin IN ('remote', 'local')),
    display_name text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT cloud_repositories_remote_length CHECK (length(canonical_remote) <= 2048),
    CONSTRAINT cloud_repositories_local_has_no_remote
        CHECK (origin = 'remote' OR canonical_remote = '')
);

-- One canonical remote maps to one cloud repository per organization. Local-only
-- repositories (empty remote) are intentionally excluded: they never collide.
CREATE UNIQUE INDEX cloud_repositories_identity_idx
    ON cloud_repositories(organization_id, canonical_remote)
    WHERE deleted_at IS NULL AND canonical_remote <> '';

-- Portable plan record. Execution facts are limited to what is machine
-- independent (repository, branch, base commit, confirmed/approved aggregate).
CREATE TABLE plans (
    id text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    cloud_repository_id text NOT NULL REFERENCES cloud_repositories(id) ON DELETE CASCADE,
    owner_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    reviewer_user_id text REFERENCES users(id) ON DELETE SET NULL,
    title text NOT NULL,
    slug text NOT NULL,
    status text NOT NULL DEFAULT 'planning'
        CHECK (status IN ('backlog', 'planning', 'in_progress', 'review', 'done', 'blocked')),
    branch text NOT NULL DEFAULT '',
    base_commit text,
    -- Aggregate snapshot pointers (not per-document). Set once the disk publish
    -- succeeds; review binds the same aggregate. FKs are added after the
    -- referenced table exists (see ALTER below) to avoid ordering constraints.
    confirmed_plan_revision_id text,
    approved_plan_revision_id text,
    -- Optimistic concurrency. A stale write is rejected with the current version.
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT plans_title_length CHECK (length(title) BETWEEN 1 AND 200),
    CONSTRAINT plans_slug_format CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
    CONSTRAINT plans_reviewer_not_owner CHECK (reviewer_user_id IS NULL OR reviewer_user_id <> owner_user_id)
);

CREATE UNIQUE INDEX plans_repo_slug_idx
    ON plans(organization_id, cloud_repository_id, slug)
    WHERE deleted_at IS NULL;
-- Serves the Artifacts index: org -> repository -> status, newest first.
CREATE INDEX plans_artifacts_idx
    ON plans(organization_id, cloud_repository_id, status, updated_at DESC)
    WHERE deleted_at IS NULL;

-- Mutable working draft (autosave target). Not authoritative and not versioned
-- content; a confirm promotes a draft into an immutable revision.
CREATE TABLE plan_drafts (
    plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('plan', 'technical_prd', 'design_prd')),
    draft_body text NOT NULL DEFAULT '',
    draft_digest text NOT NULL DEFAULT '',
    base_revision_id text,
    updated_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (plan_id, kind),
    CONSTRAINT plan_drafts_body_length CHECK (length(draft_body) <= 65536)
);

-- Immutable per-document content revisions. Append-only. kind='task' carries a
-- stable exec_task_id because task definitions ARE documents in the snapshot.
CREATE TABLE plan_document_revisions (
    id text PRIMARY KEY,
    plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('plan', 'technical_prd', 'design_prd', 'task')),
    exec_task_id text,
    seq int NOT NULL,
    body text NOT NULL,
    digest text NOT NULL,
    source text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'harness', 'import')),
    actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
    parent_revision_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    -- A task revision has an exec_task_id; no other kind may carry one.
    CONSTRAINT plan_document_revisions_task_id CHECK ((kind = 'task') = (exec_task_id IS NOT NULL)),
    CONSTRAINT plan_document_revisions_body_length CHECK (length(body) <= 65536),
    UNIQUE (plan_id, kind, exec_task_id, seq),
    -- Composite target so membership can prove a member belongs to the same plan.
    UNIQUE (plan_id, id)
);

-- Immutable AGGREGATE snapshot: proves the exact whole-plan content confirmed or
-- reviewed. Owns the aggregate digest + git tree hash. id is the client-reserved
-- planRevisionId, which makes create/confirm idempotent across retries.
CREATE TABLE plan_revisions (
    id text PRIMARY KEY,
    plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    seq int NOT NULL,
    aggregate_digest text NOT NULL,
    tree_hash text NOT NULL DEFAULT '',
    source text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'harness', 'import')),
    actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
    parent_plan_revision_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (plan_id, seq),
    -- Composite target for the same-plan foreign key below.
    UNIQUE (plan_id, id)
);

-- Now that plan_revisions exists, bind the plan pointers to real aggregates.
ALTER TABLE plans
    ADD CONSTRAINT plans_confirmed_revision_fk
        FOREIGN KEY (confirmed_plan_revision_id) REFERENCES plan_revisions(id) ON DELETE SET NULL,
    ADD CONSTRAINT plans_approved_revision_fk
        FOREIGN KEY (approved_plan_revision_id) REFERENCES plan_revisions(id) ON DELETE SET NULL;

-- Relational membership. Same-plan is enforced DECLARATIVELY: the row stores
-- plan_id and BOTH foreign keys are composite, so a member document revision and
-- its aggregate revision must share the same plan_id. Two independent FKs would
-- only prove existence, never same-plan.
CREATE TABLE plan_revision_members (
    plan_id text NOT NULL,
    plan_revision_id text NOT NULL,
    logical_path text NOT NULL,
    document_revision_id text NOT NULL,
    PRIMARY KEY (plan_revision_id, logical_path),
    FOREIGN KEY (plan_id, plan_revision_id)
        REFERENCES plan_revisions(plan_id, id) ON DELETE CASCADE,
    FOREIGN KEY (plan_id, document_revision_id)
        REFERENCES plan_document_revisions(plan_id, id) ON DELETE RESTRICT,
    CONSTRAINT plan_revision_members_path_format
        CHECK (logical_path ~ '^[A-Za-z0-9._/-]+$' AND length(logical_path) <= 512)
);

-- One sub-plan per implementation/verification checklist item. requires_evidence
-- is structural: it equals kind='verification'. There is no 'invalid' status; a
-- checked verification item without evidence is surfaced via attention instead.
CREATE TABLE sub_plans (
    id text PRIMARY KEY,
    plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    exec_task_id text NOT NULL,
    title text NOT NULL,
    position int NOT NULL DEFAULT 0,
    kind text NOT NULL CHECK (kind IN ('implementation', 'verification')),
    status text NOT NULL DEFAULT 'todo'
        CHECK (status IN ('todo', 'in_progress', 'done', 'blocked')),
    attention text NOT NULL DEFAULT 'none'
        CHECK (attention IN ('none', 'needs_evidence', 'ambiguous_id', 'orphaned')),
    evidence text,
    last_source text CHECK (last_source IN ('app', 'harness')),
    checked_by text,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT sub_plans_title_length CHECK (length(title) BETWEEN 1 AND 200),
    CONSTRAINT sub_plans_evidence_length CHECK (evidence IS NULL OR length(evidence) <= 2048),
    UNIQUE (plan_id, exec_task_id)
);
CREATE INDEX sub_plans_plan_idx ON sub_plans(plan_id, position);

-- Append-only audit, written ONLY on a task state transition (never per watcher
-- tick), so the log stays a signal and not a firehose.
CREATE TABLE sub_plan_observations (
    id text PRIMARY KEY,
    sub_plan_id text NOT NULL REFERENCES sub_plans(id) ON DELETE CASCADE,
    from_status text NOT NULL,
    to_status text NOT NULL,
    attention text NOT NULL DEFAULT 'none',
    source text NOT NULL CHECK (source IN ('app', 'harness')),
    actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
    digest text NOT NULL DEFAULT '',
    observed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sub_plan_observations_sub_plan_idx
    ON sub_plan_observations(sub_plan_id, observed_at DESC);

-- Review binds the exact aggregate snapshot it judged.
CREATE TABLE plan_reviews (
    id text PRIMARY KEY,
    plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    plan_revision_id text NOT NULL REFERENCES plan_revisions(id) ON DELETE CASCADE,
    reviewer_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    state text NOT NULL CHECK (state IN ('requested', 'commented', 'approved')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX plan_reviews_plan_idx ON plan_reviews(plan_id, created_at DESC);

CREATE TABLE plan_comments (
    id text PRIMARY KEY,
    plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    plan_revision_id text NOT NULL REFERENCES plan_revisions(id) ON DELETE CASCADE,
    section_id text NOT NULL DEFAULT '',
    selected_text text NOT NULL DEFAULT '',
    body text NOT NULL,
    author_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'addressed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT plan_comments_body_length CHECK (length(body) BETWEEN 1 AND 4096)
);
CREATE INDEX plan_comments_plan_idx ON plan_comments(plan_id, created_at DESC);

-- Drift lens comparing the last indexed aggregate against observed git refs.
CREATE TABLE plan_exec_sync (
    plan_id text PRIMARY KEY REFERENCES plans(id) ON DELETE CASCADE,
    last_indexed_plan_revision_id text REFERENCES plan_revisions(id) ON DELETE SET NULL,
    last_indexed_tree_hash text NOT NULL DEFAULT '',
    observed_worktree_head text,
    pushed_ref_head text,
    drift_state text NOT NULL DEFAULT 'in_sync'
        CHECK (drift_state IN ('in_sync', 'app_ahead', 'repo_ahead', 'conflict')),
    synced_at timestamptz NOT NULL DEFAULT now()
);

-- Idempotency ledger for every user mutation, mirroring the org-mutation pattern.
-- A retried request with the same key returns the first result instead of acting
-- twice.
CREATE TABLE plan_operations (
    idempotency_key text PRIMARY KEY,
    plan_id text REFERENCES plans(id) ON DELETE CASCADE,
    kind text NOT NULL,
    request_hash text NOT NULL DEFAULT '',
    result_ref text NOT NULL DEFAULT '',
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'succeeded', 'failed')),
    created_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down

DROP TABLE IF EXISTS plan_operations;
DROP TABLE IF EXISTS plan_exec_sync;
DROP TABLE IF EXISTS plan_comments;
DROP TABLE IF EXISTS plan_reviews;
DROP TABLE IF EXISTS sub_plan_observations;
DROP TABLE IF EXISTS sub_plans;
DROP TABLE IF EXISTS plan_revision_members;
ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_confirmed_revision_fk;
ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_approved_revision_fk;
DROP TABLE IF EXISTS plan_revisions;
DROP TABLE IF EXISTS plan_document_revisions;
DROP TABLE IF EXISTS plan_drafts;
DROP TABLE IF EXISTS plans;
DROP TABLE IF EXISTS cloud_repositories;
