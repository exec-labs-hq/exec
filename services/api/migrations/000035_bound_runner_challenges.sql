-- +goose NO TRANSACTION
-- +goose Up
CREATE INDEX CONCURRENTLY IF NOT EXISTS runner_challenges_expiry_idx
    ON runner_challenges (expires_at, id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS runner_challenges_consumed_idx
    ON runner_challenges (consumed_at, id) WHERE consumed_at IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS runner_challenges_active_enrollment_idx
    ON runner_challenges (enrollment_id, expires_at) WHERE consumed_at IS NULL;

-- +goose Down
DROP INDEX CONCURRENTLY IF EXISTS runner_challenges_active_enrollment_idx;
DROP INDEX CONCURRENTLY IF EXISTS runner_challenges_consumed_idx;
DROP INDEX CONCURRENTLY IF EXISTS runner_challenges_expiry_idx;
