-- +goose Up

-- Built-in worker routes now start with one primary. Existing second entries
-- were product defaults, not an explicit opt-in fallback choice.
DELETE FROM orchestration_builtin_role_candidates WHERE position = 1;

-- +goose Down

-- Removing an implicit fallback is intentionally not reversible.
