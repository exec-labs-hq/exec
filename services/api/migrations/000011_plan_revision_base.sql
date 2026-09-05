-- +goose Up
ALTER TABLE plan_revisions
    ADD COLUMN base_branch text,
    ADD COLUMN base_commit text,
    ADD COLUMN planned_against_commit text,
    ADD COLUMN working_tree_dirty boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE plan_revisions
    DROP COLUMN working_tree_dirty,
    DROP COLUMN planned_against_commit,
    DROP COLUMN base_commit,
    DROP COLUMN base_branch;
