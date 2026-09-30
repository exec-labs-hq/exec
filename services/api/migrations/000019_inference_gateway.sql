-- +goose Up
-- Server-side inference gateway usage (internal/inference).
--
-- The API now calls model providers itself, so the ledger gains:
-- * capability 'decision' for typed decision calls (TypeSafe Jev).
-- * cost_source 'provider' for costs the provider reported on the response.
-- * ownership_epoch 'user' for calls made by a signed-in user whose session
--   names no organization. Access is gated by the session alone, so such a
--   row is correctly owned by its user, not an unstamped writer bug.
ALTER TABLE inference_requests
    DROP CONSTRAINT inference_requests_capability_check;
ALTER TABLE inference_requests
    ADD CONSTRAINT inference_requests_capability_check
    CHECK (capability IN ('completion', 'stt', 'tts', 'realtime', 'decision'));

ALTER TABLE inference_requests
    DROP CONSTRAINT inference_requests_cost_source_check;
ALTER TABLE inference_requests
    ADD CONSTRAINT inference_requests_cost_source_check
    CHECK (cost_source IN ('', 'local', 'provider'));

ALTER TABLE inference_requests
    DROP CONSTRAINT inference_requests_ownership_epoch_check;
ALTER TABLE inference_requests
    ADD CONSTRAINT inference_requests_ownership_epoch_check
    CHECK (ownership_epoch IN ('legacy_user_only', 'organization', 'user'));

-- The contract-readiness probe must keep meaning "a writer forgot to stamp
-- ownership", so user-owned rows are excluded from it.
DROP INDEX IF EXISTS inference_requests_unowned_idx;
CREATE INDEX inference_requests_unowned_idx
    ON inference_requests(created_at)
    WHERE organization_id IS NULL AND ownership_epoch NOT IN ('legacy_user_only', 'user');

-- +goose Down
-- Rolling back fails while gateway rows exist, on purpose: billing history is
-- never deleted as a side effect of a schema rollback. Archive those rows first.
DROP INDEX IF EXISTS inference_requests_unowned_idx;
CREATE INDEX inference_requests_unowned_idx
    ON inference_requests(created_at)
    WHERE organization_id IS NULL AND ownership_epoch <> 'legacy_user_only';

ALTER TABLE inference_requests
    DROP CONSTRAINT inference_requests_ownership_epoch_check;
ALTER TABLE inference_requests
    ADD CONSTRAINT inference_requests_ownership_epoch_check
    CHECK (ownership_epoch IN ('legacy_user_only', 'organization'));

ALTER TABLE inference_requests
    DROP CONSTRAINT inference_requests_cost_source_check;
ALTER TABLE inference_requests
    ADD CONSTRAINT inference_requests_cost_source_check
    CHECK (cost_source IN ('', 'local'));

ALTER TABLE inference_requests
    DROP CONSTRAINT inference_requests_capability_check;
ALTER TABLE inference_requests
    ADD CONSTRAINT inference_requests_capability_check
    CHECK (capability IN ('completion', 'stt', 'tts', 'realtime'));
