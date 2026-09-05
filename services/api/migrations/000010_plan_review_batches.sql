-- +goose Up

-- One user submission becomes one review batch of one to three reviewers.
--
-- Before this migration a review run was an island: it carried its own plan and
-- revision, nothing tied concurrent runs together, and each run could store 200
-- comments of its own. Three reviewers therefore meant 600 comments and no way
-- to ask "what did this submission conclude".
--
-- Three properties are established here, and all three are owned by the
-- database rather than by application code, because application code is not the
-- only writer a schema has to survive:
--
--   1. Batch identity is immutable. The batch row records what was submitted -
--      organization, plan, confirmed revision, digest, who asked, when - and
--      nothing that changes afterwards. There is deliberately no state,
--      expected_run_count, or completed_at column. Those are derived from at
--      most three child rows, so a duplicate mutable copy could disagree with
--      the runs it summarizes, and the copy would win in the UI.
--
--   2. A run belongs to exactly one batch, at one ordinal, with one comment
--      allotment, and reviews the same revision its batch names. Same-batch,
--      same-plan, and same-revision are all enforced by composite foreign keys
--      rather than by two independent keys that would only prove existence.
--
--   3. A batch can never persist more than 200 AI comments in total, and never
--      more than three runs. Both are constraint triggers, below.

-- 0. The rollback archive -----------------------------------------------------

-- Rolling back re-imposes a schema with no column for batch membership and a
-- state vocabulary with no `queued` or `stopped`. The Down below copies those
-- facts here before it destroys them, and this Up restores them.
--
-- Batch facts are repeated per run on purpose. A batch has at most three runs,
-- the table is empty in the normal case, and one table restores in one ordered
-- pass instead of two tables restoring in a required order.
CREATE TABLE IF NOT EXISTS plan_review_batch_archive (
    run_id              text PRIMARY KEY,
    run_state           text NOT NULL,
    run_reason_code     text,
    -- The completion stamp travels with the state that justifies it. A rollback
    -- has to invent one for a run that never finished, and restoring the state
    -- without restoring the stamp would leave a queued run holding a completion
    -- time, which the terminal-shape constraint below correctly refuses.
    run_completed_at    timestamptz,
    reviewer_order      smallint NOT NULL,
    comment_limit       smallint NOT NULL,
    batch_id            text NOT NULL,
    organization_id     text NOT NULL,
    plan_id             text NOT NULL,
    plan_revision_id    text NOT NULL,
    plan_digest         text NOT NULL,
    created_by_user_id  text NOT NULL,
    batch_created_at    timestamptz NOT NULL,
    archived_at         timestamptz NOT NULL DEFAULT now()
);

-- 1. Same-organization binding, declared ---------------------------------------

-- A batch stores organization_id so an org-scoped history query never has to
-- join through plans. That denormalization is only safe if the database refuses
-- a batch whose organization disagrees with its plan's, which needs a composite
-- key to point at.
ALTER TABLE plans ADD CONSTRAINT plans_org_identity UNIQUE (organization_id, id);

-- 2. Immutable batch identity --------------------------------------------------

CREATE TABLE plan_review_batches (
    id                 text PRIMARY KEY,
    organization_id    text NOT NULL,
    plan_id            text NOT NULL,
    plan_revision_id   text NOT NULL,
    plan_digest        text NOT NULL,
    created_by_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at         timestamptz NOT NULL DEFAULT now(),

    -- The batch belongs to one plan in one organization, proven, not assumed.
    CONSTRAINT plan_review_batches_org_plan_fk FOREIGN KEY (organization_id, plan_id)
        REFERENCES plans(organization_id, id) ON DELETE CASCADE,
    -- The reviewed revision belongs to the same plan, proven, not assumed.
    CONSTRAINT plan_review_batches_revision_fk FOREIGN KEY (plan_id, plan_revision_id)
        REFERENCES plan_revisions(plan_id, id) ON DELETE CASCADE,
    -- Composite target for the run's same-batch-same-revision key below.
    CONSTRAINT plan_review_batches_run_identity UNIQUE (id, plan_id, plan_revision_id),

    CONSTRAINT plan_review_batches_digest_shape
        CHECK (length(plan_digest) BETWEEN 1 AND 128),
    CONSTRAINT plan_review_batches_id_shape
        CHECK (id ~ '^[A-Za-z0-9._-]{1,128}$')
);

-- Batch history is read newest-first for one plan, and bounded. `id DESC` breaks
-- the tie so a page boundary is stable when two batches share a timestamp.
CREATE INDEX plan_review_batches_plan_idx
    ON plan_review_batches(plan_id, created_at DESC, id DESC);
-- The attribution index exists for the cascade and audit paths, not for a hot read.
CREATE INDEX plan_review_batches_author_idx
    ON plan_review_batches(created_by_user_id);

-- 3. Run membership ------------------------------------------------------------

-- Nullable first: existing rows have no batch yet, and the backfill in step 4
-- is what gives them one. NOT NULL arrives in step 5, once every row is real.
ALTER TABLE plan_review_runs
    ADD COLUMN batch_id text,
    ADD COLUMN reviewer_order smallint,
    ADD COLUMN comment_limit smallint;

-- The state vocabulary widens here rather than after the backfill, because the
-- archive restore below puts back rows in the two states the old vocabulary
-- could not spell. Widening is safe at any point: every existing row already
-- satisfies the narrower set.
--
-- `queued` is admitted-but-not-started: the durable row exists before a harness
-- session does, so a run can never start without a row to settle. `stopped` is
-- the person's own decision and is not a failure, so it does not borrow
-- `failed` and a reason code to say so.
ALTER TABLE plan_review_runs DROP CONSTRAINT IF EXISTS plan_review_runs_state_check;
ALTER TABLE plan_review_runs
    ADD CONSTRAINT plan_review_runs_state_check
        CHECK (state IN ('queued', 'running', 'succeeded', 'failed', 'stopped'));

-- 4. Backfill: every historical run becomes its own one-run batch ---------------

-- A historical run was a complete submission by definition - the old surface
-- could only start one reviewer - so a one-run batch is the truthful shape, not
-- a placeholder. The deterministic id makes a re-run of this migration a no-op
-- rather than a second batch for the same run.

-- 4a. Restore anything a previous rollback had to set aside.
--
-- Row by row and forgiving by design: an archived row was valid under the
-- schema that archived it, which is not necessarily this one. One row that no
-- longer fits must not abort the migration for everyone else, and must not be
-- silently discarded either. Whatever cannot be restored stays archived, where
-- an operator can find it.
-- +goose StatementBegin
DO $$
DECLARE archived plan_review_batch_archive%ROWTYPE;
BEGIN
    FOR archived IN
        SELECT * FROM plan_review_batch_archive ORDER BY batch_created_at, batch_id, reviewer_order
    LOOP
        BEGIN
            INSERT INTO plan_review_batches (
                id, organization_id, plan_id, plan_revision_id, plan_digest,
                created_by_user_id, created_at)
            VALUES (
                archived.batch_id, archived.organization_id, archived.plan_id,
                archived.plan_revision_id, archived.plan_digest,
                archived.created_by_user_id, archived.batch_created_at)
            ON CONFLICT (id) DO NOTHING;

            UPDATE plan_review_runs SET
                batch_id = archived.batch_id,
                reviewer_order = archived.reviewer_order,
                comment_limit = archived.comment_limit,
                state = archived.run_state,
                reason_code = archived.run_reason_code,
                completed_at = archived.run_completed_at
            WHERE id = archived.run_id;
        EXCEPTION WHEN others THEN
            RAISE WARNING 'review run % could not be restored (%); it stays archived', archived.run_id, SQLERRM;
        END;
    END LOOP;
END $$;
-- +goose StatementEnd

-- 4b. Give every remaining run a batch of its own.
INSERT INTO plan_review_batches (
    id, organization_id, plan_id, plan_revision_id, plan_digest, created_by_user_id, created_at)
SELECT 'batch_' || md5(run.id), plan.organization_id, run.plan_id, run.plan_revision_id,
       revision.aggregate_digest, plan.owner_user_id, run.created_at
FROM plan_review_runs run
JOIN plans plan ON plan.id = run.plan_id
JOIN plan_revisions revision ON revision.id = run.plan_revision_id
WHERE run.batch_id IS NULL
ON CONFLICT (id) DO NOTHING;

UPDATE plan_review_runs SET
    batch_id = 'batch_' || md5(id),
    reviewer_order = 0,
    -- The historical per-run ceiling. A one-run batch keeps the whole allotment,
    -- which is also what the new allocation formula produces for one reviewer.
    comment_limit = 200
WHERE batch_id IS NULL;

-- A run whose plan or revision disappeared has no batch to belong to and no
-- content left to describe. Its comments already cascaded away with the
-- revision, so the row is a tombstone, not history.
DELETE FROM plan_review_runs WHERE batch_id IS NULL;

-- 5. Lock the membership invariants in ------------------------------------------

ALTER TABLE plan_review_runs
    ALTER COLUMN batch_id SET NOT NULL,
    ALTER COLUMN reviewer_order SET NOT NULL,
    ALTER COLUMN comment_limit SET NOT NULL;

ALTER TABLE plan_review_runs
    -- Same batch, same plan, same revision, in one key. Three separate keys
    -- would each prove existence and none would prove agreement.
    ADD CONSTRAINT plan_review_runs_batch_fk
        FOREIGN KEY (batch_id, plan_id, plan_revision_id)
        REFERENCES plan_review_batches(id, plan_id, plan_revision_id) ON DELETE CASCADE,
    -- Up to three reviewers, at stable ordinals, so submitted order survives a
    -- reload and never depends on a completion race.
    ADD CONSTRAINT plan_review_runs_order_range
        CHECK (reviewer_order BETWEEN 0 AND 2),
    ADD CONSTRAINT plan_review_runs_limit_range
        CHECK (comment_limit BETWEEN 1 AND 200),
    ADD CONSTRAINT plan_review_runs_batch_order_unique
        UNIQUE (batch_id, reviewer_order),
    -- One reviewer pair reviews a batch once. Two identical reviewers would
    -- double the provider cost for one opinion.
    ADD CONSTRAINT plan_review_runs_batch_reviewer_unique
        UNIQUE (batch_id, harness_id, model_id);

CREATE INDEX plan_review_runs_batch_idx ON plan_review_runs(batch_id, reviewer_order);

-- 6. The terminal-state shape ---------------------------------------------------

-- The older schema bounded the reason code's length and nothing else, so a row
-- written before these rules existed can disagree with them. Normalize the few
-- shapes that are possible before declaring the rules, so one legacy row cannot
-- block the migration for everyone. Restored archive rows are already
-- consistent - they came from a schema that enforced exactly this - so nothing
-- here can undo step 4a.
UPDATE plan_review_runs SET completed_at = now()
WHERE state IN ('succeeded', 'failed', 'stopped') AND completed_at IS NULL;
UPDATE plan_review_runs SET completed_at = NULL
WHERE state IN ('queued', 'running') AND completed_at IS NOT NULL;
UPDATE plan_review_runs SET reason_code = NULL
WHERE state NOT IN ('failed', 'stopped') AND reason_code IS NOT NULL;
UPDATE plan_review_runs SET reason_code = 'review_interrupted'
WHERE state IN ('failed', 'stopped') AND reason_code IS NULL;

ALTER TABLE plan_review_runs
    -- A terminal run has a completion time and a live one does not. Batch
    -- completion is derived from these stamps, so a terminal run without one
    -- would make its batch look permanently unfinished.
    ADD CONSTRAINT plan_review_runs_terminal_shape
        CHECK ((state IN ('succeeded', 'failed', 'stopped')) = (completed_at IS NOT NULL)),
    -- A reason code explains a refusal. A success that carried one, or a
    -- failure that did not, would leave the UI guessing which sentence to show.
    ADD CONSTRAINT plan_review_runs_reason_shape
        CHECK ((reason_code IS NOT NULL) = (state IN ('failed', 'stopped')));

-- 7. The comment budget, owned by the database ----------------------------------

-- The product ceiling is 200 AI comments per submission across all reviewers.
-- The service allocates that as per-run limits before any reviewer starts; these
-- two triggers are what make the ceiling true even if it did not.

-- +goose StatementBegin
CREATE FUNCTION enforce_plan_review_batch_budget() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE run_count int; allotted int;
BEGIN
    SELECT count(*), COALESCE(sum(comment_limit), 0) INTO run_count, allotted
    FROM plan_review_runs WHERE batch_id = NEW.batch_id;
    IF run_count > 3 THEN
        RAISE EXCEPTION 'review batch % would hold % runs; at most 3 are allowed', NEW.batch_id, run_count
            USING ERRCODE = 'check_violation';
    END IF;
    IF allotted > 200 THEN
        RAISE EXCEPTION 'review batch % would allot % comments; at most 200 are allowed', NEW.batch_id, allotted
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END $$;
-- +goose StatementEnd

CREATE TRIGGER plan_review_runs_batch_budget
AFTER INSERT OR UPDATE OF batch_id, comment_limit ON plan_review_runs
FOR EACH ROW EXECUTE FUNCTION enforce_plan_review_batch_budget();

-- One run cannot spend another run's allotment. Without this, a reviewer that
-- returned 200 comments would consume the whole batch budget and the ceiling
-- would depend entirely on the validator remembering to divide.
-- +goose StatementBegin
CREATE FUNCTION enforce_plan_review_comment_limit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allotted int; stored int;
BEGIN
    SELECT comment_limit INTO allotted FROM plan_review_runs WHERE id = NEW.ai_run_id;
    IF NOT FOUND THEN
        -- The foreign key is the authority on a missing run; this trigger only
        -- polices volume, so it must not invent a second error for one cause.
        RETURN NULL;
    END IF;
    SELECT count(*) INTO stored FROM plan_comments WHERE ai_run_id = NEW.ai_run_id;
    IF stored > allotted THEN
        RAISE EXCEPTION 'review run % would store % comments; its allotment is %', NEW.ai_run_id, stored, allotted
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END $$;
-- +goose StatementEnd

CREATE TRIGGER plan_comments_review_limit
AFTER INSERT ON plan_comments
FOR EACH ROW WHEN (NEW.ai_run_id IS NOT NULL)
EXECUTE FUNCTION enforce_plan_review_comment_limit();

-- 8. Retire restored archive rows ----------------------------------------------

DELETE FROM plan_review_batch_archive a
WHERE EXISTS (SELECT 1 FROM plan_review_runs r WHERE r.id = a.run_id AND r.batch_id = a.batch_id);

-- +goose Down

-- The archive is created here as well as in the Up. A rollback must never fail
-- because the table it needs is missing, which is what would happen to a
-- database migrated by an earlier revision of this file.
CREATE TABLE IF NOT EXISTS plan_review_batch_archive (
    run_id              text PRIMARY KEY,
    run_state           text NOT NULL,
    run_reason_code     text,
    run_completed_at    timestamptz,
    reviewer_order      smallint NOT NULL,
    comment_limit       smallint NOT NULL,
    batch_id            text NOT NULL,
    organization_id     text NOT NULL,
    plan_id             text NOT NULL,
    plan_revision_id    text NOT NULL,
    plan_digest         text NOT NULL,
    created_by_user_id  text NOT NULL,
    batch_created_at    timestamptz NOT NULL,
    archived_at         timestamptz NOT NULL DEFAULT now()
);

-- Preserve first, destroy second. Every fact this rollback is about to lose -
-- batch membership, reviewer order, comment allotment, and the two states the
-- old vocabulary cannot spell - is copied whole, so re-running the Up restores
-- it exactly.
INSERT INTO plan_review_batch_archive (
    run_id, run_state, run_reason_code, run_completed_at, reviewer_order, comment_limit, batch_id,
    organization_id, plan_id, plan_revision_id, plan_digest, created_by_user_id, batch_created_at)
SELECT run.id, run.state, run.reason_code, run.completed_at, run.reviewer_order, run.comment_limit, batch.id,
       batch.organization_id, batch.plan_id, batch.plan_revision_id, batch.plan_digest,
       batch.created_by_user_id, batch.created_at
FROM plan_review_runs run
JOIN plan_review_batches batch ON batch.id = run.batch_id
ON CONFLICT (run_id) DO UPDATE SET
    run_state = EXCLUDED.run_state,
    run_reason_code = EXCLUDED.run_reason_code,
    run_completed_at = EXCLUDED.run_completed_at,
    reviewer_order = EXCLUDED.reviewer_order,
    comment_limit = EXCLUDED.comment_limit,
    batch_id = EXCLUDED.batch_id,
    organization_id = EXCLUDED.organization_id,
    plan_id = EXCLUDED.plan_id,
    plan_revision_id = EXCLUDED.plan_revision_id,
    plan_digest = EXCLUDED.plan_digest,
    created_by_user_id = EXCLUDED.created_by_user_id,
    batch_created_at = EXCLUDED.batch_created_at,
    archived_at = now();

DROP TRIGGER IF EXISTS plan_comments_review_limit ON plan_comments;
DROP FUNCTION IF EXISTS enforce_plan_review_comment_limit;
DROP TRIGGER IF EXISTS plan_review_runs_batch_budget ON plan_review_runs;
DROP FUNCTION IF EXISTS enforce_plan_review_batch_budget;

-- The shape constraints go before the state rewrite below, because that rewrite
-- deliberately contradicts them for one statement.
ALTER TABLE plan_review_runs
    DROP CONSTRAINT IF EXISTS plan_review_runs_reason_shape,
    DROP CONSTRAINT IF EXISTS plan_review_runs_terminal_shape,
    DROP CONSTRAINT IF EXISTS plan_review_runs_state_check;

-- The old vocabulary has no word for either state. `stopped` was the person's
-- decision and `queued` never started, so both become failures with a truthful
-- reason rather than a fabricated success. The archive above holds the originals.
UPDATE plan_review_runs SET state = 'failed', reason_code = 'review_stopped',
    completed_at = COALESCE(completed_at, now()) WHERE state = 'stopped';
UPDATE plan_review_runs SET state = 'failed', reason_code = 'interrupted',
    completed_at = COALESCE(completed_at, now()) WHERE state = 'queued';

ALTER TABLE plan_review_runs
    ADD CONSTRAINT plan_review_runs_state_check
        CHECK (state IN ('running', 'succeeded', 'failed'));

DROP INDEX IF EXISTS plan_review_runs_batch_idx;
ALTER TABLE plan_review_runs
    DROP CONSTRAINT IF EXISTS plan_review_runs_batch_reviewer_unique,
    DROP CONSTRAINT IF EXISTS plan_review_runs_batch_order_unique,
    DROP CONSTRAINT IF EXISTS plan_review_runs_limit_range,
    DROP CONSTRAINT IF EXISTS plan_review_runs_order_range,
    DROP CONSTRAINT IF EXISTS plan_review_runs_batch_fk,
    DROP COLUMN IF EXISTS comment_limit,
    DROP COLUMN IF EXISTS reviewer_order,
    DROP COLUMN IF EXISTS batch_id;

DROP TABLE IF EXISTS plan_review_batches;
ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_org_identity;
