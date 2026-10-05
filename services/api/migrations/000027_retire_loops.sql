-- +goose Up

-- Loops are local to the Mac that runs them, and nothing reads the team-visible
-- copy any more. The rows were a lagging projection of state the device owns,
-- so dropping them loses nothing authoritative. The composite repository key
-- from 000012 stays: the rollback of 000026 points a foreign key at it.
DROP TABLE IF EXISTS loop_run_summaries;
DROP TABLE IF EXISTS loops;

-- +goose Down

-- Restore the empty schema as 000026 left it. The projected rows are not
-- restored: the owning device keeps the originals.
CREATE TABLE loops (
    id                  text PRIMARY KEY,
    organization_id     text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    cloud_repository_id text NOT NULL,
    -- The owner is the person whose Mac executes this Loop. In this release they
    -- are also its only writer: there is no device registry yet, so a second
    -- writer would be an edit no device is obliged to notice.
    owner_user_id       text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    name                text NOT NULL,
    objective           text NOT NULL,
    loop_type           text NOT NULL CHECK (loop_type IN ('goal', 'scheduled')),
    state               text NOT NULL CHECK (state IN ('enabled', 'paused')),
    -- Schedule shape: local wall-clock time, a seven-bit weekday mask where bit 0
    -- is Monday, and an IANA zone. There is deliberately no 'daily' or 'weekly'
    -- discriminator: daily is the mask 127, and a second representation of the
    -- same fact is a second thing that can be wrong. The label is a UI concern.
    schedule_local_time text,
    schedule_weekdays   integer,
    schedule_timezone   text,
    max_run_seconds     integer NOT NULL CHECK (max_run_seconds BETWEEN 60 AND 86400),
    -- The owning device's version of this definition. Assigned there, monotonic,
    -- and used here only to discard a projection that arrived out of order.
    version             bigint NOT NULL CHECK (version > 0),
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    deleted_at          timestamptz,
    UNIQUE (organization_id, id),
    FOREIGN KEY (organization_id, cloud_repository_id)
        REFERENCES cloud_repositories(organization_id, id) ON DELETE CASCADE,
    CONSTRAINT loops_name_length CHECK (length(name) BETWEEN 1 AND 120),
    CONSTRAINT loops_objective_length CHECK (length(objective) BETWEEN 1 AND 16384),
    CONSTRAINT loops_timezone_length CHECK (schedule_timezone IS NULL OR length(schedule_timezone) BETWEEN 1 AND 64),
    CONSTRAINT loops_local_time_format
        CHECK (schedule_local_time IS NULL OR schedule_local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    CONSTRAINT loops_schedule_shape CHECK (
        (loop_type = 'goal'
            AND schedule_local_time IS NULL AND schedule_weekdays IS NULL AND schedule_timezone IS NULL)
        OR
        (loop_type = 'scheduled'
            AND schedule_local_time IS NOT NULL AND schedule_timezone IS NOT NULL
            AND schedule_weekdays BETWEEN 1 AND 127)
    )
);

-- Serves the Loops index: one organization, newest first, keyset paginated.
CREATE INDEX loops_org_updated_idx
    ON loops(organization_id, updated_at DESC, id DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX loops_repository_idx
    ON loops(organization_id, cloud_repository_id, updated_at DESC, id DESC)
    WHERE deleted_at IS NULL;

CREATE TABLE loop_run_summaries (
    id                 text PRIMARY KEY,
    organization_id    text NOT NULL,
    loop_id            text NOT NULL,
    -- The definition version this Run was admitted against, so history stays
    -- readable after the Loop is edited. It is a snapshot pointer, not a link:
    -- editing a Loop never rewrites what an earlier Run was asked to do.
    definition_version bigint NOT NULL CHECK (definition_version > 0),
    trigger_kind       text NOT NULL CHECK (trigger_kind IN ('goal_initial', 'schedule', 'run_now')),
    scheduled_for      timestamptz,
    status             text NOT NULL CHECK (status IN (
        'queued', 'preparing', 'ready', 'blocked', 'failed', 'time_limit_exceeded', 'stopped')),
    -- A finite reason code from the owning device, never free text and never a
    -- path, so a summary cannot become a channel for one person's filesystem.
    reason_code        text,
    started_at         timestamptz,
    finished_at        timestamptz,
    version            bigint NOT NULL CHECK (version > 0),
    -- When this projection was accepted. A reader on another Mac needs to know
    -- how stale the answer is; without it, a device that went offline mid-Run
    -- looks identical to one that is still working.
    projected_at       timestamptz NOT NULL DEFAULT now(),
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (organization_id, loop_id) REFERENCES loops(organization_id, id) ON DELETE CASCADE,
    CONSTRAINT loop_run_summaries_reason_length CHECK (reason_code IS NULL OR length(reason_code) BETWEEN 1 AND 64),
    CONSTRAINT loop_run_summaries_schedule_has_time
        CHECK (trigger_kind <> 'schedule' OR scheduled_for IS NOT NULL)
);

CREATE INDEX loop_run_summaries_loop_created_idx
    ON loop_run_summaries(loop_id, created_at DESC, id DESC);
CREATE INDEX loop_run_summaries_org_updated_idx
    ON loop_run_summaries(organization_id, updated_at DESC, id DESC);
-- One scheduled occurrence of one Loop is one Run, no matter how many times a
-- device retries the projection or how its clock behaves.
CREATE UNIQUE INDEX loop_run_summaries_schedule_once_idx
    ON loop_run_summaries(loop_id, scheduled_for)
    WHERE scheduled_for IS NOT NULL;
