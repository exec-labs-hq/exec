-- +goose Up

-- A selected effort is part of a worker route, not a local composer preference.
-- Keeping it with the model makes a fallback's launch reproducible after a
-- desktop restart or a role edit on another machine.
ALTER TABLE orchestration_role_candidates
    ADD COLUMN model_effort text CHECK (length(model_effort) BETWEEN 1 AND 64);

-- +goose Down

ALTER TABLE orchestration_role_candidates DROP COLUMN model_effort;
