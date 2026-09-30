-- +goose Up
-- Durable idempotency for paid decision requests.
--
-- A client can give up on a decision request while the gateway still completes
-- and is charged for it. Retrying with the same Idempotency-Key replays the
-- recorded outcome instead of buying the decision again.
--
-- One row per (user, key). Scoping by user means one user's key can never
-- observe or collide with another's. Only the request digest and the decision
-- answers are stored, never the request body. Rows expire after 24 hours.
--   pending   a call holds the claim; claim_id fences out a stale holder.
--   completed the paid answer, kept in response for replay.
-- A call refused before the provider did any work deletes its claim, so the same
-- key may be tried again. Migration 000025 adds the outcome-unknown state.
CREATE TABLE inference_idempotency (
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 128),
    request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
    claim_id uuid NOT NULL,
    state text NOT NULL CHECK (state IN ('pending', 'completed')),
    response jsonb,
    claimed_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (user_id, idempotency_key),
    CHECK ((state = 'completed') = (response IS NOT NULL))
);

CREATE INDEX inference_idempotency_expires_idx ON inference_idempotency(expires_at);

-- +goose Down
DROP TABLE IF EXISTS inference_idempotency;
