-- +goose Up

ALTER TABLE cloud_repositories
    ADD COLUMN default_branch text NOT NULL DEFAULT '';

ALTER TABLE plans
    ADD COLUMN require_human_approval boolean NOT NULL DEFAULT false;

ALTER TABLE plan_exec_sync
    ADD COLUMN confirmed_blob text,
    ADD COLUMN observed_head_commit text,
    ADD COLUMN committed_here boolean,
    ADD COLUMN shared boolean,
    ADD COLUMN git_observed_at timestamptz;

CREATE TABLE plan_reviewers (
    id text PRIMARY KEY,
    plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('human', 'ai')),
    user_id text REFERENCES users(id) ON DELETE CASCADE,
    harness_id text,
    model_id text,
    state text NOT NULL DEFAULT 'active' CHECK (state IN ('invited', 'active', 'removed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT plan_reviewers_identity_shape CHECK (
        (kind = 'human' AND user_id IS NOT NULL AND harness_id IS NULL AND model_id IS NULL)
        OR
        (kind = 'ai' AND user_id IS NULL AND harness_id IS NOT NULL AND model_id IS NOT NULL)
    )
);
CREATE UNIQUE INDEX plan_reviewers_human_idx
    ON plan_reviewers(plan_id, user_id) WHERE kind = 'human';
CREATE UNIQUE INDEX plan_reviewers_ai_idx
    ON plan_reviewers(plan_id, harness_id, model_id) WHERE kind = 'ai';
CREATE INDEX plan_reviewers_active_plan_idx
    ON plan_reviewers(plan_id, kind, state);

-- Preserve the phase-1 single reviewer while moving all new behavior to the
-- relational model. The deterministic id makes a retry safe.
INSERT INTO plan_reviewers (id, plan_id, kind, user_id, state)
SELECT 'reviewer_' || md5(id || ':' || reviewer_user_id), id, 'human', reviewer_user_id, 'active'
FROM plans
WHERE reviewer_user_id IS NOT NULL
ON CONFLICT DO NOTHING;

ALTER TABLE plans DROP COLUMN reviewer_user_id;

CREATE TABLE plan_review_runs (
    id text PRIMARY KEY,
    plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    plan_revision_id text NOT NULL,
    harness_id text NOT NULL,
    model_id text NOT NULL,
    state text NOT NULL CHECK (state IN ('running', 'succeeded', 'failed')),
    reason_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    CONSTRAINT plan_review_runs_reason_length CHECK (reason_code IS NULL OR length(reason_code) <= 128),
    CONSTRAINT plan_review_runs_revision_fk FOREIGN KEY (plan_id, plan_revision_id)
        REFERENCES plan_revisions(plan_id, id) ON DELETE CASCADE
);
CREATE INDEX plan_review_runs_plan_idx
    ON plan_review_runs(plan_id, created_at DESC);

ALTER TABLE plan_comments
    ALTER COLUMN author_user_id DROP NOT NULL,
    ADD COLUMN source text NOT NULL DEFAULT 'human' CHECK (source IN ('human', 'ai')),
    ADD COLUMN author_ref text NOT NULL DEFAULT '',
    ADD COLUMN anchor_section text NOT NULL DEFAULT '',
    ADD COLUMN anchor_selection text NOT NULL DEFAULT '',
    ADD COLUMN severity text CHECK (severity IN ('low', 'med', 'high')),
    ADD COLUMN suggested_fix text,
    ADD COLUMN ai_run_id text REFERENCES plan_review_runs(id) ON DELETE CASCADE,
    ADD CONSTRAINT plan_comments_source_shape CHECK (
        (source = 'human' AND author_user_id IS NOT NULL AND ai_run_id IS NULL AND severity IS NULL)
        OR
        (source = 'ai' AND author_user_id IS NULL AND ai_run_id IS NOT NULL AND severity IS NOT NULL)
    ),
    ADD CONSTRAINT plan_comments_anchor_selection_length CHECK (length(anchor_selection) <= 2048),
    ADD CONSTRAINT plan_comments_suggested_fix_length CHECK (suggested_fix IS NULL OR length(suggested_fix) <= 4096);

UPDATE plan_comments
SET author_ref = author_user_id,
    anchor_section = section_id,
    anchor_selection = selected_text;

ALTER TABLE plan_reviews
    ALTER COLUMN reviewer_user_id DROP NOT NULL,
    ADD COLUMN kind text NOT NULL DEFAULT 'human' CHECK (kind IN ('human', 'ai')),
    ADD COLUMN verdict text CHECK (verdict IN ('approved', 'changes_requested')),
    ADD COLUMN ai_run_id text REFERENCES plan_review_runs(id) ON DELETE CASCADE,
    ADD CONSTRAINT plan_reviews_kind_shape CHECK (
        (kind = 'human' AND reviewer_user_id IS NOT NULL AND ai_run_id IS NULL)
        OR
        (kind = 'ai' AND reviewer_user_id IS NULL AND ai_run_id IS NOT NULL)
    );

UPDATE plan_reviews
SET verdict = CASE WHEN state = 'approved' THEN 'approved' ELSE 'changes_requested' END;

ALTER TABLE plan_reviews
    ALTER COLUMN verdict SET NOT NULL;

CREATE UNIQUE INDEX plan_reviews_human_revision_idx
    ON plan_reviews(plan_id, plan_revision_id, reviewer_user_id)
    WHERE kind = 'human';
CREATE UNIQUE INDEX plan_reviews_ai_run_idx
    ON plan_reviews(ai_run_id) WHERE kind = 'ai';
CREATE INDEX plan_comments_ai_run_idx
    ON plan_comments(ai_run_id) WHERE source = 'ai';

-- The one and only owner of the human-approval gate. Every input to the gate
-- (reviewer set, per-reviewer verdict, the confirmed revision pointer, and the
-- require-approval flag) recomputes through this single function via the triggers
-- below, so the formula is never duplicated in application code.
-- +goose StatementBegin
CREATE FUNCTION recompute_plan_human_approval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_plan_id text;
BEGIN
    -- The gate is keyed by plan id. On the plans table that is the row's own id;
    -- on the review tables it is the plan_id column. Branching on TG_TABLE_NAME
    -- lets one function serve every trigger without a field that does not exist.
    IF TG_TABLE_NAME = 'plans' THEN
        target_plan_id := COALESCE(NEW.id, OLD.id);
    ELSE
        target_plan_id := COALESCE(NEW.plan_id, OLD.plan_id);
    END IF;
    UPDATE plans p
    SET approved_plan_revision_id = CASE
        WHEN p.require_human_approval
         AND p.confirmed_plan_revision_id IS NOT NULL
         AND EXISTS (
             SELECT 1 FROM plan_reviewers pr
             WHERE pr.plan_id = p.id AND pr.kind = 'human' AND pr.state IN ('invited', 'active')
         )
         AND NOT EXISTS (
             SELECT 1 FROM plan_reviewers pr
             WHERE pr.plan_id = p.id AND pr.kind = 'human' AND pr.state IN ('invited', 'active')
               AND NOT EXISTS (
                   SELECT 1 FROM plan_reviews rv
                   WHERE rv.plan_id = p.id
                     AND rv.plan_revision_id = p.confirmed_plan_revision_id
                     AND rv.reviewer_user_id = pr.user_id
                     AND rv.kind = 'human' AND rv.verdict = 'approved'
               )
         ) THEN p.confirmed_plan_revision_id
        ELSE NULL
    END,
    updated_at = now()
    WHERE p.id = target_plan_id;
    RETURN NULL;
END $$;
-- +goose StatementEnd

CREATE TRIGGER plan_reviewers_recompute_approval
AFTER INSERT OR UPDATE OR DELETE ON plan_reviewers
FOR EACH ROW EXECUTE FUNCTION recompute_plan_human_approval();

CREATE TRIGGER plan_reviews_recompute_approval
AFTER INSERT OR UPDATE OR DELETE ON plan_reviews
FOR EACH ROW EXECUTE FUNCTION recompute_plan_human_approval();

-- The plans row itself carries two gate inputs: require_human_approval and the
-- confirmed revision pointer. Recompute when either changes. The WHEN guard
-- excludes the function's own write (it only touches approved_plan_revision_id
-- and updated_at), which is what prevents unbounded trigger recursion.
CREATE TRIGGER plans_recompute_approval
AFTER UPDATE ON plans
FOR EACH ROW
WHEN (OLD.require_human_approval IS DISTINCT FROM NEW.require_human_approval
   OR OLD.confirmed_plan_revision_id IS DISTINCT FROM NEW.confirmed_plan_revision_id)
EXECUTE FUNCTION recompute_plan_human_approval();

-- +goose Down

DELETE FROM plan_reviews WHERE kind = 'ai';
DELETE FROM plan_comments WHERE source = 'ai';
DROP TRIGGER IF EXISTS plans_recompute_approval ON plans;
DROP TRIGGER IF EXISTS plan_reviews_recompute_approval ON plan_reviews;
DROP TRIGGER IF EXISTS plan_reviewers_recompute_approval ON plan_reviewers;
DROP FUNCTION IF EXISTS recompute_plan_human_approval;
DROP INDEX IF EXISTS plan_reviews_human_revision_idx;
DROP INDEX IF EXISTS plan_reviews_ai_run_idx;
DROP INDEX IF EXISTS plan_comments_ai_run_idx;
ALTER TABLE plan_reviews DROP CONSTRAINT IF EXISTS plan_reviews_kind_shape;
ALTER TABLE plan_reviews DROP COLUMN IF EXISTS ai_run_id;
ALTER TABLE plan_reviews DROP COLUMN IF EXISTS verdict;
ALTER TABLE plan_reviews DROP COLUMN IF EXISTS kind;
ALTER TABLE plan_reviews ALTER COLUMN reviewer_user_id SET NOT NULL;
ALTER TABLE plan_comments DROP CONSTRAINT IF EXISTS plan_comments_anchor_selection_length;
ALTER TABLE plan_comments DROP CONSTRAINT IF EXISTS plan_comments_suggested_fix_length;
ALTER TABLE plan_comments DROP CONSTRAINT IF EXISTS plan_comments_source_shape;
ALTER TABLE plan_comments DROP COLUMN IF EXISTS ai_run_id;
ALTER TABLE plan_comments DROP COLUMN IF EXISTS anchor_selection;
ALTER TABLE plan_comments DROP COLUMN IF EXISTS anchor_section;
ALTER TABLE plan_comments DROP COLUMN IF EXISTS suggested_fix;
ALTER TABLE plan_comments DROP COLUMN IF EXISTS severity;
ALTER TABLE plan_comments DROP COLUMN IF EXISTS author_ref;
ALTER TABLE plan_comments DROP COLUMN IF EXISTS source;
ALTER TABLE plan_comments ALTER COLUMN author_user_id SET NOT NULL;
DROP TABLE IF EXISTS plan_review_runs;
ALTER TABLE plans ADD COLUMN reviewer_user_id text REFERENCES users(id) ON DELETE SET NULL;
UPDATE plans p SET reviewer_user_id = chosen.user_id
FROM (
    SELECT DISTINCT ON (plan_id) plan_id, user_id
    FROM plan_reviewers
    WHERE kind = 'human' AND state <> 'removed'
    ORDER BY plan_id, created_at, id
) chosen
WHERE chosen.plan_id = p.id;
ALTER TABLE plans ADD CONSTRAINT plans_reviewer_not_owner
    CHECK (reviewer_user_id IS NULL OR reviewer_user_id <> owner_user_id);
DROP TABLE IF EXISTS plan_reviewers;
ALTER TABLE plan_exec_sync DROP COLUMN IF EXISTS git_observed_at;
ALTER TABLE plan_exec_sync DROP COLUMN IF EXISTS shared;
ALTER TABLE plan_exec_sync DROP COLUMN IF EXISTS committed_here;
ALTER TABLE plan_exec_sync DROP COLUMN IF EXISTS observed_head_commit;
ALTER TABLE plan_exec_sync DROP COLUMN IF EXISTS confirmed_blob;
ALTER TABLE plans DROP COLUMN IF EXISTS require_human_approval;
ALTER TABLE cloud_repositories DROP COLUMN IF EXISTS default_branch;
