-- +goose Up

-- Plan data is no longer part of the active product surface. Keep it outside
-- the application schema rather than deleting customer-authored material as an
-- incidental consequence of a feature retirement. The API has no access path
-- to this schema, and the Down migration can restore the exact prior shape.
CREATE SCHEMA retired_plans;

-- Goal and Run history remains a supported team projection. Its plan origin
-- and trigger describe Kanban state, not a foreign key to the retired Plan
-- product, so they remain intact. Preserve only the attachment value needed to
-- restore a pre-retirement schema during an approved rollback.
CREATE TABLE retired_plans.goal_plan_links (
    goal_id text PRIMARY KEY REFERENCES goals(id) ON DELETE CASCADE,
    plan_id text
);

INSERT INTO retired_plans.goal_plan_links (goal_id, plan_id)
SELECT id, plan_id
FROM goals
WHERE plan_id IS NOT NULL;
ALTER TABLE goals DROP COLUMN plan_id;

-- These functions are Plan-only database behavior. A schema move does not
-- move functions, so explicitly retire them before their tables leave public.
-- The human-approval function was already retired by migration 000009, but the
-- defensive drop prevents an older, partially migrated database from retaining
-- an active Plan entry point.
DROP TRIGGER IF EXISTS plan_comments_thread_depth ON plan_comments;
DROP TRIGGER IF EXISTS plan_comments_review_limit ON plan_comments;
DROP TRIGGER IF EXISTS plan_review_runs_batch_budget ON plan_review_runs;
DROP TRIGGER IF EXISTS plans_recompute_approval ON plans;
DROP TRIGGER IF EXISTS plan_reviews_recompute_approval ON plan_reviews;
DROP TRIGGER IF EXISTS plan_reviewers_recompute_approval ON plan_reviewers;
DROP FUNCTION IF EXISTS enforce_plan_comment_thread_depth;
DROP FUNCTION IF EXISTS enforce_plan_review_comment_limit;
DROP FUNCTION IF EXISTS enforce_plan_review_batch_budget;
DROP FUNCTION IF EXISTS recompute_plan_human_approval;

-- Move every Plan-owned table as a unit. PostgreSQL preserves their rows,
-- indexes, constraints, and relationships while removing the tables from the
-- active schema. Keeping these as schema moves, rather than destructive drops,
-- makes a failed rollout or an approved rollback recoverable.
ALTER TABLE plans SET SCHEMA retired_plans;
ALTER TABLE plan_drafts SET SCHEMA retired_plans;
ALTER TABLE plan_document_revisions SET SCHEMA retired_plans;
ALTER TABLE plan_revisions SET SCHEMA retired_plans;
ALTER TABLE plan_revision_members SET SCHEMA retired_plans;
ALTER TABLE sub_plans SET SCHEMA retired_plans;
ALTER TABLE sub_plan_observations SET SCHEMA retired_plans;
ALTER TABLE plan_reviews SET SCHEMA retired_plans;
ALTER TABLE plan_comments SET SCHEMA retired_plans;
ALTER TABLE plan_exec_sync SET SCHEMA retired_plans;
ALTER TABLE plan_operations SET SCHEMA retired_plans;
ALTER TABLE plan_reviewers SET SCHEMA retired_plans;
ALTER TABLE plan_review_runs SET SCHEMA retired_plans;
ALTER TABLE plan_comment_thread_archive SET SCHEMA retired_plans;
ALTER TABLE plan_review_batches SET SCHEMA retired_plans;
ALTER TABLE plan_review_batch_archive SET SCHEMA retired_plans;

-- +goose Down

-- Restore the Plan-owned relations first so the historical schema is present
-- before callers can resume using the pre-retirement API version.
ALTER TABLE retired_plans.plans SET SCHEMA public;
ALTER TABLE retired_plans.plan_drafts SET SCHEMA public;
ALTER TABLE retired_plans.plan_document_revisions SET SCHEMA public;
ALTER TABLE retired_plans.plan_revisions SET SCHEMA public;
ALTER TABLE retired_plans.plan_revision_members SET SCHEMA public;
ALTER TABLE retired_plans.sub_plans SET SCHEMA public;
ALTER TABLE retired_plans.sub_plan_observations SET SCHEMA public;
ALTER TABLE retired_plans.plan_reviews SET SCHEMA public;
ALTER TABLE retired_plans.plan_comments SET SCHEMA public;
ALTER TABLE retired_plans.plan_exec_sync SET SCHEMA public;
ALTER TABLE retired_plans.plan_operations SET SCHEMA public;
ALTER TABLE retired_plans.plan_reviewers SET SCHEMA public;
ALTER TABLE retired_plans.plan_review_runs SET SCHEMA public;
ALTER TABLE retired_plans.plan_comment_thread_archive SET SCHEMA public;
ALTER TABLE retired_plans.plan_review_batches SET SCHEMA public;
ALTER TABLE retired_plans.plan_review_batch_archive SET SCHEMA public;

ALTER TABLE goals ADD COLUMN plan_id text;
UPDATE goals AS goal
SET plan_id = archived.plan_id
FROM retired_plans.goal_plan_links AS archived
WHERE archived.goal_id = goal.id;

DROP TABLE retired_plans.goal_plan_links;
DROP SCHEMA retired_plans;

-- These are the current Plan-only constraints at migration 000017. Restore
-- them after the Plan tables return to public so an approved downgrade returns
-- to the exact prior database behavior.
-- +goose StatementBegin
CREATE FUNCTION enforce_plan_comment_thread_depth() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_parent text; parent_plan text; parent_source text;
BEGIN
    IF NEW.parent_comment_id IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT parent_comment_id, plan_id, source
      INTO parent_parent, parent_plan, parent_source
    FROM plan_comments WHERE id = NEW.parent_comment_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'parent comment % does not exist', NEW.parent_comment_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF parent_parent IS NOT NULL THEN
        RAISE EXCEPTION 'a reply cannot be replied to'
            USING ERRCODE = 'check_violation';
    END IF;
    IF parent_plan <> NEW.plan_id THEN
        RAISE EXCEPTION 'a reply must belong to its parent plan'
            USING ERRCODE = 'check_violation';
    END IF;
    IF parent_source <> 'human' THEN
        RAISE EXCEPTION 'only a human comment can be replied to'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
-- +goose StatementEnd

CREATE TRIGGER plan_comments_thread_depth
BEFORE INSERT OR UPDATE OF parent_comment_id ON plan_comments
FOR EACH ROW EXECUTE FUNCTION enforce_plan_comment_thread_depth();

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

-- +goose StatementBegin
CREATE FUNCTION enforce_plan_review_comment_limit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allotted int; stored int;
BEGIN
    SELECT comment_limit INTO allotted FROM plan_review_runs WHERE id = NEW.ai_run_id;
    IF NOT FOUND THEN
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
