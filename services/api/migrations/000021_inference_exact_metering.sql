-- +goose Up
-- Billing-grade metering for the inference gateway.
--
-- 1. Exact money. numeric(18,8) rounded provider costs: a TypeSafe Jev call
--    reported at 0.000015036 was stored as 0.00001504, and Postgres rounds
--    half away from zero, so the error always leans the same way and grows
--    with volume. twelve fractional digits hold every amount a provider reports.
--    This is a pure widening; no stored value changes. Changing the scale
--    rewrites the table under an ACCESS EXCLUSIVE lock; at the table's size
--    when this ships (realtime rows only) that is well under a second, but a
--    large table would need an expand-and-backfill migration instead.
ALTER TABLE inference_requests
    ALTER COLUMN input_cost_usd     TYPE numeric(24,12),
    ALTER COLUMN output_cost_usd    TYPE numeric(24,12),
    ALTER COLUMN reasoning_cost_usd TYPE numeric(24,12),
    ALTER COLUMN total_cost_usd     TYPE numeric(24,12);

-- 2. Write-ahead entries. The gateway writes a 'pending' row before it calls a
--    provider and settles it afterwards, so every provider call leaves exactly
--    one row. A row still pending after a crash is visible, never lost.
ALTER TABLE inference_requests
    DROP CONSTRAINT inference_requests_status_check;
ALTER TABLE inference_requests
    ADD CONSTRAINT inference_requests_status_check
    CHECK (status IN ('ok', 'error', 'canceled', 'pending'));

-- 3. The provider's generation ID. request_id is now the gateway's own ID,
--    known before the call; the provider's ID arrives with the response.
ALTER TABLE inference_requests
    ADD COLUMN provider_request_id text
        CHECK (provider_request_id IS NULL OR length(provider_request_id) BETWEEN 1 AND 255);
CREATE UNIQUE INDEX inference_requests_provider_request_idx
    ON inference_requests(provider, provider_request_id)
    WHERE provider_request_id IS NOT NULL;

-- Gateway rows written before this migration used the provider ID as request_id.
UPDATE inference_requests
    SET provider_request_id = request_id
    WHERE cost_source = 'provider';

-- +goose Down
-- Rollback fails while pending entries exist, on purpose: billing records are
-- never rewritten as a side effect of a schema rollback. Settle them first.
-- Narrowing the money columns rounds values back to eight fractional digits.
DROP INDEX IF EXISTS inference_requests_provider_request_idx;
ALTER TABLE inference_requests DROP COLUMN IF EXISTS provider_request_id;

ALTER TABLE inference_requests
    DROP CONSTRAINT inference_requests_status_check;
ALTER TABLE inference_requests
    ADD CONSTRAINT inference_requests_status_check
    CHECK (status IN ('ok', 'error', 'canceled'));

ALTER TABLE inference_requests
    ALTER COLUMN input_cost_usd     TYPE numeric(18,8),
    ALTER COLUMN output_cost_usd    TYPE numeric(18,8),
    ALTER COLUMN reasoning_cost_usd TYPE numeric(18,8),
    ALTER COLUMN total_cost_usd     TYPE numeric(18,8);
