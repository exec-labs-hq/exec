-- +goose Up

-- Goals and Runs are no longer uploaded to the cloud. Plans are committed to
-- the repository under .exec/plans, so every clone already carries them, and
-- nothing reads these tables any more. Their rows were a lagging copy of state
-- each device still owns, so dropping them loses nothing authoritative.
DROP TABLE IF EXISTS retired_plans.goal_plan_links;
DROP TABLE IF EXISTS goal_runs;
DROP TABLE IF EXISTS goals;

-- +goose Down

-- Restore the empty schema as 000025 left it. The copied rows are not restored:
-- they were uploads from devices, which keep the originals.
CREATE TABLE goals (
    id                  text PRIMARY KEY,
    organization_id     text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    cloud_repository_id text NOT NULL,
    owner_user_id       text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    goal_key            text NOT NULL,
    slug                text NOT NULL,
    title               text NOT NULL,
    objective           text NOT NULL DEFAULT '',
    origin              text NOT NULL CHECK (origin IN ('chat', 'plan', 'schedule')),
    priority            text NOT NULL DEFAULT 'none'
        CHECK (priority IN ('none', 'low', 'medium', 'high', 'urgent')),
    schedule_local_time text,
    schedule_weekdays   integer,
    schedule_timezone   text,
    schedule_state      text CHECK (schedule_state IN ('enabled', 'paused')),
    schedule_max_run_seconds integer CHECK (schedule_max_run_seconds BETWEEN 60 AND 2592000),
    version             bigint NOT NULL CHECK (version > 0),
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    deleted_at          timestamptz,
    UNIQUE (organization_id, id),
    UNIQUE (organization_id, cloud_repository_id, goal_key),
    FOREIGN KEY (organization_id, cloud_repository_id)
        REFERENCES cloud_repositories(organization_id, id) ON DELETE CASCADE,
    CONSTRAINT goals_key_length CHECK (length(goal_key) BETWEEN 1 AND 64),
    CONSTRAINT goals_slug_format CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
    CONSTRAINT goals_title_length CHECK (length(title) BETWEEN 1 AND 200),
    CONSTRAINT goals_objective_length CHECK (length(objective) <= 16384),
    CONSTRAINT goals_timezone_length
        CHECK (schedule_timezone IS NULL OR length(schedule_timezone) BETWEEN 1 AND 64),
    CONSTRAINT goals_local_time_format
        CHECK (schedule_local_time IS NULL OR schedule_local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    CONSTRAINT goals_schedule_shape CHECK (
        (schedule_local_time IS NULL AND schedule_weekdays IS NULL
            AND schedule_timezone IS NULL AND schedule_state IS NULL
            AND schedule_max_run_seconds IS NULL)
        OR
        (schedule_local_time IS NOT NULL AND schedule_weekdays BETWEEN 1 AND 127
            AND schedule_timezone IS NOT NULL AND schedule_state IS NOT NULL
            AND schedule_max_run_seconds IS NOT NULL)
    )
);

CREATE INDEX goals_org_updated_idx
    ON goals(organization_id, updated_at DESC, id DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX goals_repository_idx
    ON goals(organization_id, cloud_repository_id, updated_at DESC, id DESC)
    WHERE deleted_at IS NULL;

CREATE TABLE goal_runs (
    id              text PRIMARY KEY,
    organization_id text NOT NULL,
    goal_id         text NOT NULL,
    goal_version    bigint NOT NULL CHECK (goal_version > 0),
    attempt_no      bigint NOT NULL CHECK (attempt_no > 0),
    trigger         text NOT NULL CHECK (trigger IN ('chat', 'plan', 'schedule', 'manual')),
    phase           text NOT NULL CHECK (phase IN (
        'planning', 'preparing', 'running', 'needs_human', 'review', 'settled'
    )),
    progress_summary text CHECK (progress_summary IS NULL OR length(progress_summary) BETWEEN 1 AND 280),
    outcome         text CHECK (outcome IN (
        'succeeded', 'failed', 'stopped', 'time_limit_exceeded'
    )),
    scheduled_for   timestamptz,
    started_at      timestamptz,
    ended_at        timestamptz,
    version         bigint NOT NULL CHECK (version > 0),
    projected_at    timestamptz NOT NULL DEFAULT now(),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (organization_id, goal_id)
        REFERENCES goals(organization_id, id) ON DELETE CASCADE,
    UNIQUE (goal_id, attempt_no),
    CONSTRAINT goal_runs_settlement_shape
        CHECK ((phase = 'settled') = (outcome IS NOT NULL)),
    CONSTRAINT goal_runs_time_order
        CHECK (started_at IS NULL OR ended_at IS NULL OR ended_at >= started_at)
);

CREATE INDEX goal_runs_goal_created_idx
    ON goal_runs(goal_id, created_at DESC, id DESC);
CREATE INDEX goal_runs_org_updated_idx
    ON goal_runs(organization_id, updated_at DESC, id DESC);

CREATE TABLE retired_plans.goal_plan_links (
    goal_id text PRIMARY KEY REFERENCES goals(id) ON DELETE CASCADE,
    plan_id text
);
