-- +goose Up
-- Realtime provider IDs come from an authenticated user's device. One user's
-- report must not suppress another user's usage when the IDs collide.
DROP INDEX inference_requests_provider_request_idx;
CREATE UNIQUE INDEX inference_requests_provider_request_idx
    ON inference_requests(user_id, provider, provider_request_id)
    WHERE provider_request_id IS NOT NULL;

-- +goose Down
-- If different users now hold the same provider ID, restoring global
-- uniqueness fails instead of deleting either user's billing history.
DROP INDEX inference_requests_provider_request_idx;
CREATE UNIQUE INDEX inference_requests_provider_request_idx
    ON inference_requests(provider, provider_request_id)
    WHERE provider_request_id IS NOT NULL;
