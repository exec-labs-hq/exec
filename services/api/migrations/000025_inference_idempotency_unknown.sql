-- +goose Up
-- An idempotent decision that may have been bought but has no recorded answer.
--
-- A provider timeout, a lost connection or a server that died mid-call can all
-- happen after the provider accepted and charged the call. Releasing the key
-- then would let a retry buy the same decision again, so the key is kept in
-- this state and the gateway never buys it again by itself. A late answer from
-- the original attempt still completes it. The record expires with the rest.
ALTER TABLE inference_idempotency DROP CONSTRAINT inference_idempotency_state_check;
ALTER TABLE inference_idempotency
    ADD CONSTRAINT inference_idempotency_state_check
    CHECK (state IN ('pending', 'unknown', 'completed'));

-- +goose Down
DELETE FROM inference_idempotency WHERE state = 'unknown';
ALTER TABLE inference_idempotency DROP CONSTRAINT inference_idempotency_state_check;
ALTER TABLE inference_idempotency
    ADD CONSTRAINT inference_idempotency_state_check
    CHECK (state IN ('pending', 'completed'));
