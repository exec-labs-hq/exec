-- +goose Up
-- Bring-your-own SSH runner enrollments and one-time proof-of-possession challenges.
-- Raw claim codes and lease tokens are never persisted; only SHA-256 digests are stored.

CREATE TABLE runner_enrollments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    organization_id TEXT NULL,
    host_id TEXT NOT NULL,
    runner_instance_id TEXT NOT NULL,
    public_key_ed25519 BYTEA NOT NULL CHECK (octet_length(public_key_ed25519) = 32),
    key_fingerprint TEXT NOT NULL,
    bootstrap_challenge_sha256 TEXT NOT NULL,
    claim_code_sha256 TEXT NULL,
    claim_expires_at TIMESTAMPTZ NOT NULL,
    claimed_at TIMESTAMPTZ NULL,
    identity_generation BIGINT NOT NULL DEFAULT 1,
    lease_token_sha256 TEXT NULL,
    lease_expires_at TIMESTAMPTZ NULL,
    revoked_at TIMESTAMPTZ NULL,
    revoke_reason TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX runner_enrollments_active_instance_idx
    ON runner_enrollments (user_id, runner_instance_id)
    WHERE revoked_at IS NULL;

CREATE UNIQUE INDEX runner_enrollments_lease_token_idx
    ON runner_enrollments (lease_token_sha256)
    WHERE lease_token_sha256 IS NOT NULL AND revoked_at IS NULL;

CREATE INDEX runner_enrollments_user_host_idx
    ON runner_enrollments (user_id, host_id);

CREATE TABLE runner_challenges (
    id TEXT PRIMARY KEY,
    enrollment_id TEXT NOT NULL REFERENCES runner_enrollments(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('claim', 'renew')),
    nonce TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX runner_challenges_enrollment_idx
    ON runner_challenges (enrollment_id);

-- +goose Down
DROP TABLE IF EXISTS runner_challenges;
DROP TABLE IF EXISTS runner_enrollments;
