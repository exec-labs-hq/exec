-- +goose Up
-- The provider's usage object exactly as returned (token counts, cost and its
-- breakdown, BYOK flag), stored next to the typed metering columns so no field
-- a provider reports is lost for billing. Metering only: never prompts or
-- responses.
ALTER TABLE inference_requests
    ADD COLUMN provider_usage jsonb NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(provider_usage) = 'object');

-- +goose Down
ALTER TABLE inference_requests DROP COLUMN IF EXISTS provider_usage;
