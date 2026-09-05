-- +goose Up

-- Priority is a portable triage fact. It belongs to the plan index, rather
-- than a renderer-only label, so every organization member sees the same
-- urgency and optimistic concurrency protects competing edits.
ALTER TABLE plans
    ADD COLUMN priority text NOT NULL DEFAULT 'none'
        CHECK (priority IN ('none', 'low', 'medium', 'high', 'urgent'));

-- +goose Down

ALTER TABLE plans DROP COLUMN IF EXISTS priority;
