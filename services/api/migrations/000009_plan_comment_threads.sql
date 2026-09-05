-- +goose Up

-- Comment threads replace human approval as the review mechanism.
--
-- Two changes, one migration, because they are one product decision: a plan is
-- reviewed by talking about it and resolving what was raised, not by collecting
-- verdicts. Keeping the approval gate alongside threads would leave two answers
-- to "has this plan been reviewed", and the one nobody uses would rot.

-- 0. The rollback archive -----------------------------------------------------

-- Rolling back re-imposes a schema that cannot hold everything this migration
-- allows: replies have no column to live in, and a long body has no room. The
-- Down below therefore copies those rows here before it changes anything, and
-- this Up restores them. A rollback during an incident must not be the thing
-- that destroys a colleague's review.
--
-- This table deliberately outlives a rollback. It is small, it is empty in the
-- normal case, and it is the only reason the pair of migrations is reversible
-- with data rather than only with an empty database.
CREATE TABLE IF NOT EXISTS plan_comment_thread_archive (
    id                  text PRIMARY KEY,
    plan_id             text NOT NULL,
    plan_revision_id    text NOT NULL,
    parent_comment_id   text,
    section_id          text NOT NULL,
    selected_text       text NOT NULL,
    anchor_section      text NOT NULL,
    anchor_selection    text NOT NULL,
    body                text NOT NULL,
    author_user_id      text,
    author_ref          text NOT NULL,
    source              text NOT NULL,
    state               text NOT NULL,
    resolved_by_user_id text,
    resolved_at         timestamptz,
    created_at          timestamptz NOT NULL,
    archived_at         timestamptz NOT NULL DEFAULT now()
);

-- 1. Threads -----------------------------------------------------------------

-- A reply is a comment whose parent is a root comment. Depth is 1 by
-- construction: the parent must itself have no parent, enforced below by a
-- trigger, because a self-referencing CHECK cannot read another row.
ALTER TABLE plan_comments
    ADD COLUMN parent_comment_id text REFERENCES plan_comments(id) ON DELETE CASCADE,
    ADD COLUMN resolved_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN resolved_at timestamptz;

-- A reply is always human, carries no anchor of its own, no AI metadata, and no
-- state. The root owns where the thread points and whether it is settled, so a
-- reply that carried either would give one thread two answers.
ALTER TABLE plan_comments
    ADD CONSTRAINT plan_comments_reply_shape CHECK (
        parent_comment_id IS NULL
        OR (source = 'human' AND ai_run_id IS NULL AND severity IS NULL
            AND suggested_fix IS NULL AND anchor_section = '' AND anchor_selection = ''
            AND state = 'open' AND resolved_at IS NULL AND resolved_by_user_id IS NULL)
    );

-- Resolution is recorded with its time, or not at all, and a resolver without a
-- resolution is not a state this table can hold. Otherwise notes.md could name
-- someone as having closed a thread that is still open.
ALTER TABLE plan_comments
    ADD CONSTRAINT plan_comments_resolution_shape CHECK (
        (state = 'resolved') = (resolved_at IS NOT NULL)
        AND (resolved_by_user_id IS NULL OR resolved_at IS NOT NULL)
    );

-- The state vocabulary is open | resolved. No shipped code ever wrote
-- `addressed`, but a row carrying it is still someone's decision, so it is
-- preserved rather than reopened. The resolver is genuinely unknown and stays
-- NULL; the timestamp is this migration's, which is the truthful answer to
-- "when did we learn this was resolved". A rollback and re-run restores the
-- real stamp from the archive below.
ALTER TABLE plan_comments DROP CONSTRAINT IF EXISTS plan_comments_state_check;
UPDATE plan_comments SET state = 'resolved', resolved_at = now()
WHERE state = 'addressed' AND parent_comment_id IS NULL;
-- A reply has no state of its own, so an `addressed` reply is a schema artifact
-- rather than a decision. It becomes open, which is what the thread's own state
-- already says about it.
UPDATE plan_comments SET state = 'open'
WHERE state = 'addressed' AND parent_comment_id IS NOT NULL;
ALTER TABLE plan_comments
    ADD CONSTRAINT plan_comments_state_check CHECK (state IN ('open', 'resolved'));

-- Bodies and quoted selections are uncapped by policy: a review comment may be
-- as long as the reviewer needs. The HTTP request ceiling remains the only
-- bound, so memory stays finite without the domain guessing a word count.
ALTER TABLE plan_comments DROP CONSTRAINT IF EXISTS plan_comments_body_length;
ALTER TABLE plan_comments DROP CONSTRAINT IF EXISTS plan_comments_anchor_selection_length;
ALTER TABLE plan_comments
    ADD CONSTRAINT plan_comments_body_present CHECK (length(btrim(body)) > 0);

CREATE INDEX plan_comments_thread_idx ON plan_comments(plan_id, parent_comment_id, created_at);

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
    -- An AI finding is not a conversation. A reply attached to one would be
    -- invisible in the rail and in notes.md, which read human threads only, so
    -- the row must never exist rather than exist unreadably.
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

-- 2. Restore anything a previous rollback had to set aside ---------------------

-- Row by row, and forgiving by design.
--
-- An archived row was valid under the schema that archived it, which is not
-- necessarily this one: a later revision can tighten an invariant that some
-- older row no longer satisfies. One such row must not abort the migration for
-- everyone else, and it must not be silently dropped either. Each row gets its
-- own savepoint; whatever cannot be restored stays in the archive, where an
-- operator can find it.
--
-- Roots are restored before replies so a reply always finds its parent.
-- +goose StatementBegin
DO $$
DECLARE archived plan_comment_thread_archive%ROWTYPE;
BEGIN
    FOR archived IN
        SELECT * FROM plan_comment_thread_archive
        ORDER BY (parent_comment_id IS NOT NULL), created_at, id
    LOOP
        BEGIN
            IF EXISTS (SELECT 1 FROM plan_comments c WHERE c.id = archived.id) THEN
                -- The row survived the rollback; only its shortened or dropped
                -- fields need putting back.
                UPDATE plan_comments SET
                    body = archived.body,
                    anchor_selection = archived.anchor_selection,
                    selected_text = archived.selected_text,
                    state = archived.state,
                    resolved_by_user_id = archived.resolved_by_user_id,
                    resolved_at = archived.resolved_at
                WHERE id = archived.id;
            ELSE
                INSERT INTO plan_comments (
                    id, plan_id, plan_revision_id, parent_comment_id, section_id, selected_text,
                    anchor_section, anchor_selection, body, author_user_id, author_ref, source,
                    state, resolved_by_user_id, resolved_at, created_at)
                VALUES (
                    archived.id, archived.plan_id, archived.plan_revision_id, archived.parent_comment_id,
                    archived.section_id, archived.selected_text, archived.anchor_section,
                    archived.anchor_selection, archived.body, archived.author_user_id,
                    archived.author_ref, archived.source, archived.state,
                    archived.resolved_by_user_id, archived.resolved_at, archived.created_at);
            END IF;
        EXCEPTION WHEN others THEN
            RAISE WARNING 'plan comment % could not be restored (%); it stays archived', archived.id, SQLERRM;
        END;
    END LOOP;
END $$;
-- +goose StatementEnd

-- Archived rows that are back in the table have done their job. Anything that
-- could not be restored - a plan deleted while rolled back, for instance -
-- stays here rather than being silently discarded.
DELETE FROM plan_comment_thread_archive a
WHERE EXISTS (SELECT 1 FROM plan_comments c WHERE c.id = a.id);

-- 3. Retire human approval ----------------------------------------------------

-- The gate, its inputs, and its recompute triggers all go together. AI review
-- keeps plan_reviews and plan_reviewers; those tables become AI-only, which the
-- new CHECKs make impossible to drift back from.
DROP TRIGGER IF EXISTS plans_recompute_approval ON plans;
DROP TRIGGER IF EXISTS plan_reviews_recompute_approval ON plan_reviews;
DROP TRIGGER IF EXISTS plan_reviewers_recompute_approval ON plan_reviewers;
DROP FUNCTION IF EXISTS recompute_plan_human_approval;

DELETE FROM plan_reviews WHERE kind = 'human';
DELETE FROM plan_reviewers WHERE kind = 'human';

DROP INDEX IF EXISTS plan_reviews_human_revision_idx;
DROP INDEX IF EXISTS plan_reviewers_human_idx;

ALTER TABLE plan_reviews ADD CONSTRAINT plan_reviews_ai_only CHECK (kind = 'ai');
ALTER TABLE plan_reviewers ADD CONSTRAINT plan_reviewers_ai_only CHECK (kind = 'ai');

ALTER TABLE plans
    DROP COLUMN IF EXISTS approved_plan_revision_id,
    DROP COLUMN IF EXISTS require_human_approval;

-- +goose Down

-- The archive is created here as well as in the Up. A rollback must never fail
-- because the table it needs is missing, which is exactly what would happen to
-- a database migrated by an earlier revision of this file.
CREATE TABLE IF NOT EXISTS plan_comment_thread_archive (
    id                  text PRIMARY KEY,
    plan_id             text NOT NULL,
    plan_revision_id    text NOT NULL,
    parent_comment_id   text,
    section_id          text NOT NULL,
    selected_text       text NOT NULL,
    anchor_section      text NOT NULL,
    anchor_selection    text NOT NULL,
    body                text NOT NULL,
    author_user_id      text,
    author_ref          text NOT NULL,
    source              text NOT NULL,
    state               text NOT NULL,
    resolved_by_user_id text,
    resolved_at         timestamptz,
    created_at          timestamptz NOT NULL,
    archived_at         timestamptz NOT NULL DEFAULT now()
);

-- Preserve first, destroy second. Every row this rollback is about to delete or
-- shorten is copied whole, so re-running the Up restores it byte for byte.
INSERT INTO plan_comment_thread_archive (
    id, plan_id, plan_revision_id, parent_comment_id, section_id, selected_text,
    anchor_section, anchor_selection, body, author_user_id, author_ref, source,
    state, resolved_by_user_id, resolved_at, created_at)
SELECT id, plan_id, plan_revision_id, parent_comment_id, section_id, selected_text,
       anchor_section, anchor_selection, body, author_user_id, author_ref, source,
       state, resolved_by_user_id, resolved_at, created_at
FROM plan_comments
WHERE parent_comment_id IS NOT NULL
   OR state = 'resolved'
   OR length(body) > 4096
   OR length(anchor_selection) > 2048
   OR length(selected_text) > 2048
ON CONFLICT (id) DO UPDATE SET
    parent_comment_id = EXCLUDED.parent_comment_id,
    section_id = EXCLUDED.section_id,
    selected_text = EXCLUDED.selected_text,
    anchor_section = EXCLUDED.anchor_section,
    anchor_selection = EXCLUDED.anchor_selection,
    body = EXCLUDED.body,
    state = EXCLUDED.state,
    resolved_by_user_id = EXCLUDED.resolved_by_user_id,
    resolved_at = EXCLUDED.resolved_at,
    archived_at = now();

ALTER TABLE plans
    ADD COLUMN require_human_approval boolean NOT NULL DEFAULT false,
    ADD COLUMN approved_plan_revision_id text;
ALTER TABLE plans ADD CONSTRAINT plans_approved_revision_fk
    FOREIGN KEY (approved_plan_revision_id) REFERENCES plan_revisions(id) ON DELETE SET NULL;

ALTER TABLE plan_reviewers DROP CONSTRAINT IF EXISTS plan_reviewers_ai_only;
ALTER TABLE plan_reviews DROP CONSTRAINT IF EXISTS plan_reviews_ai_only;
CREATE UNIQUE INDEX plan_reviewers_human_idx
    ON plan_reviewers(plan_id, user_id) WHERE kind = 'human';
CREATE UNIQUE INDEX plan_reviews_human_revision_idx
    ON plan_reviews(plan_id, plan_revision_id, reviewer_user_id)
    WHERE kind = 'human';

-- +goose StatementBegin
CREATE FUNCTION recompute_plan_human_approval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_plan_id text;
BEGIN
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
CREATE TRIGGER plans_recompute_approval
AFTER UPDATE ON plans
FOR EACH ROW
WHEN (OLD.require_human_approval IS DISTINCT FROM NEW.require_human_approval
   OR OLD.confirmed_plan_revision_id IS DISTINCT FROM NEW.confirmed_plan_revision_id)
EXECUTE FUNCTION recompute_plan_human_approval();

DROP TRIGGER IF EXISTS plan_comments_thread_depth ON plan_comments;
DROP FUNCTION IF EXISTS enforce_plan_comment_thread_depth;
DROP INDEX IF EXISTS plan_comments_thread_idx;
-- Both shape constraints go first: each one is contradicted by a step below -
-- renaming the state away from `resolved` while a resolution stamp is still
-- present, and dropping the columns those stamps live in.
ALTER TABLE plan_comments DROP CONSTRAINT IF EXISTS plan_comments_resolution_shape;
ALTER TABLE plan_comments DROP CONSTRAINT IF EXISTS plan_comments_reply_shape;
ALTER TABLE plan_comments DROP CONSTRAINT IF EXISTS plan_comments_body_present;
-- The archive above holds the originals; these two statements only make the
-- surviving rows fit the reinstated limits.
UPDATE plan_comments SET body = left(body, 4096) WHERE length(body) > 4096;
UPDATE plan_comments SET anchor_selection = left(anchor_selection, 2048) WHERE length(anchor_selection) > 2048;
ALTER TABLE plan_comments
    ADD CONSTRAINT plan_comments_body_length CHECK (length(body) BETWEEN 1 AND 4096),
    ADD CONSTRAINT plan_comments_anchor_selection_length CHECK (length(anchor_selection) <= 2048);
DELETE FROM plan_comments WHERE parent_comment_id IS NOT NULL;
ALTER TABLE plan_comments DROP CONSTRAINT IF EXISTS plan_comments_state_check;
UPDATE plan_comments SET state = 'addressed' WHERE state = 'resolved';
ALTER TABLE plan_comments
    ADD CONSTRAINT plan_comments_state_check CHECK (state IN ('open', 'addressed'));
ALTER TABLE plan_comments
    DROP COLUMN IF EXISTS resolved_at,
    DROP COLUMN IF EXISTS resolved_by_user_id,
    DROP COLUMN IF EXISTS parent_comment_id;
