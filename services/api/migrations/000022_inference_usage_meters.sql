-- +goose Up
-- BREAKING for the previous API binary: this drops and renames inference_requests
-- columns it still uses. Release with drain-and-migrate, not a rolling rollout
-- (services/api/README.md, "Breaking releases").
--
-- Normalize inference metering into a header and meter lines.
--
-- inference_requests is one row per provider call: who asked, for what, how it
-- ended, and the total the provider billed. inference_usage holds what the
-- call consumed as (meter, unit, quantity) lines, so a new kind of usage -
-- audio, images, web searches, video seconds - is a new meter name in code,
-- never a new column. Quantities are integers because each unit is chosen at
-- a granularity that makes them integral (token, millisecond, image, ...).
--
-- The billed total stays on the header because providers often report only a
-- total; summing lines would invent numbers. A line carries a cost only when
-- the provider itemized it. Meters are measurements, not addends (see the
-- column comment), so billing reads the header total, never a sum of lines.
--
-- Every row this migration can meet was written by the realtime outbox (cost
-- unavailable, recorded as "0") or by the gateway (000019+). Anything else is
-- refused below rather than silently dropped.
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM inference_requests
               WHERE cost_source <> 'provider' AND cost_status = 'final' AND total_cost_usd > 0) THEN
        RAISE EXCEPTION '000022: inference_requests holds non-provider costs this schema cannot represent';
    END IF;
END $$;
-- +goose StatementEnd

CREATE TABLE inference_usage (
    request_id uuid NOT NULL REFERENCES inference_requests(id) ON DELETE CASCADE,
    meter text NOT NULL CHECK (meter ~ '^[a-z][a-z0-9_]{0,63}$'),
    unit text NOT NULL CHECK (unit ~ '^[a-z][a-z0-9_]{0,31}$'),
    quantity bigint NOT NULL CHECK (quantity >= 0),
    cost_usd numeric(24,12) CHECK (cost_usd >= 0),
    PRIMARY KEY (request_id, meter)
);

COMMENT ON COLUMN inference_usage.meter IS
    'A measurement, not an addend: reasoning_tokens is part of output_tokens, and cached_read_tokens, '
    'cached_write_tokens, and input_audio_tokens are part of input_tokens. Total tokens are '
    'input_tokens + output_tokens. Bill from inference_requests.cost_usd, never from a sum of lines.';

ALTER TABLE inference_requests
    ADD COLUMN cost_usd numeric(24,12) CHECK (cost_usd >= 0),
    ADD COLUMN cost_state text NOT NULL DEFAULT 'unknown'
        CHECK (cost_state IN ('reported', 'none', 'unknown')),
    ADD COLUMN completed_at timestamptz,
    ADD COLUMN duration_ms bigint CHECK (duration_ms >= 0);

-- Meter lines from the old per-kind columns. Zero quantities are not stored:
-- an absent line means nothing of that kind was consumed.
INSERT INTO inference_usage (request_id, meter, unit, quantity, cost_usd)
SELECT r.id, m.meter, m.unit, m.quantity, m.cost_usd
FROM inference_requests r
CROSS JOIN LATERAL (VALUES
    ('input_tokens',        'token',       r.input_tokens,        NULLIF(r.input_cost_usd, 0)),
    ('output_tokens',       'token',       r.output_tokens,       NULLIF(r.output_cost_usd, 0)),
    ('reasoning_tokens',    'token',       r.reasoning_tokens,    NULL::numeric),
    ('cached_read_tokens',  'token',       r.cached_read_tokens,  NULL::numeric),
    ('cached_write_tokens', 'token',       r.cached_write_tokens, NULL::numeric),
    ('input_audio_tokens',  'token',       r.audio_input_tokens,  NULL::numeric),
    ('output_audio_tokens', 'token',       r.audio_output_tokens, NULL::numeric),
    ('input_audio_ms',      'millisecond', r.audio_input_ms,      NULL::numeric),
    ('output_audio_ms',     'millisecond', r.audio_output_ms,     NULL::numeric)
) AS m(meter, unit, quantity, cost_usd)
WHERE m.quantity > 0;

-- Header: one cost state replaces cost_source/cost_accuracy/cost_status, and an
-- unknown charge is NULL instead of a zero plus a flag. 'none' is the gateway's
-- refusal before running (contract_calculated zero). Realtime rows carried a
-- placeholder "0" marked unavailable: that is unknown, not free. Rows reported
-- by the desktop keep their provider ID as the deduplication key.
UPDATE inference_requests SET
    cost_state = CASE
        WHEN status = 'pending' OR cost_status IN ('pending', 'unavailable') THEN 'unknown'
        WHEN cost_source = 'provider' AND cost_accuracy = 'contract_calculated' THEN 'none'
        WHEN cost_source = 'provider' THEN 'reported'
        ELSE 'unknown'
    END,
    duration_ms = NULLIF(total_ms, 0),
    completed_at = CASE WHEN status = 'pending' THEN NULL
                        ELSE created_at + total_ms * interval '1 millisecond' END,
    provider_request_id = COALESCE(provider_request_id,
                                   CASE WHEN cost_source <> 'provider' THEN request_id END);
UPDATE inference_requests SET cost_usd = CASE WHEN cost_state = 'unknown' THEN NULL ELSE total_cost_usd END;

ALTER TABLE inference_requests
    ADD CONSTRAINT inference_requests_cost_known_check
    CHECK ((cost_state = 'unknown') = (cost_usd IS NULL));

ALTER TABLE inference_requests RENAME COLUMN provider_usage TO provider_report;

DROP INDEX IF EXISTS inference_requests_pending_cost_idx;
CREATE INDEX inference_requests_unknown_cost_idx
    ON inference_requests(created_at)
    WHERE cost_state = 'unknown';

-- Moved into inference_usage or cost_state, duplicated by id, or never written
-- (verified empty before this migration).
ALTER TABLE inference_requests
    DROP COLUMN request_id,
    DROP COLUMN path,
    DROP COLUMN cost_source,
    DROP COLUMN cost_accuracy,
    DROP COLUMN cost_status,
    DROP COLUMN pricing_profile,
    DROP COLUMN pricing_version,
    DROP COLUMN pricing_effective_at,
    DROP COLUMN billing_unit,
    DROP COLUMN billable_quantity,
    DROP COLUMN unit_rate_usd,
    DROP COLUMN pricing_features,
    DROP COLUMN input_tokens,
    DROP COLUMN output_tokens,
    DROP COLUMN reasoning_tokens,
    DROP COLUMN cached_read_tokens,
    DROP COLUMN cached_write_tokens,
    DROP COLUMN audio_input_tokens,
    DROP COLUMN audio_output_tokens,
    DROP COLUMN total_tokens,
    DROP COLUMN input_cost_usd,
    DROP COLUMN output_cost_usd,
    DROP COLUMN reasoning_cost_usd,
    DROP COLUMN total_cost_usd,
    DROP COLUMN audio_input_ms,
    DROP COLUMN audio_output_ms,
    DROP COLUMN processed_audio_seconds,
    DROP COLUMN billable_audio_seconds,
    DROP COLUMN audio_channels,
    DROP COLUMN characters,
    DROP COLUMN provider_credits,
    DROP COLUMN open_ms,
    DROP COLUMN first_byte_ms,
    DROP COLUMN total_ms,
    DROP COLUMN provider_ms,
    DROP COLUMN bytes_in,
    DROP COLUMN bytes_out,
    DROP COLUMN event_count,
    DROP COLUMN cost_reconciled_at;

-- +goose Down
-- Rebuild the 000021 shape from the header and meter lines. Every request and
-- every measurement survives; no row is deleted. Refuse rollback when a meter,
-- unit, or itemized cost cannot be represented in the older fixed columns.
-- Postgres never reuses a dropped column's slot, so each down/up cycle uses
-- about 40 of the table's 1600; fine for a rare rollback, never for a loop.
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM inference_usage
        WHERE NOT (
            (meter IN ('input_tokens', 'output_tokens', 'reasoning_tokens',
                       'cached_read_tokens', 'cached_write_tokens',
                       'input_audio_tokens', 'output_audio_tokens') AND unit = 'token')
            OR (meter IN ('input_audio_ms', 'output_audio_ms') AND unit = 'millisecond')
        ) OR (cost_usd IS NOT NULL AND meter NOT IN ('input_tokens', 'output_tokens'))
    ) THEN
        RAISE EXCEPTION '000022: inference_usage holds meters the older schema cannot represent';
    END IF;
END $$;
-- +goose StatementEnd

ALTER TABLE inference_requests
    ADD COLUMN request_id text,
    ADD COLUMN path text NOT NULL DEFAULT 'direct' CHECK (path IN ('direct')),
    ADD COLUMN cost_source text NOT NULL DEFAULT '' CHECK (cost_source IN ('', 'local', 'provider')),
    ADD COLUMN cost_accuracy text NOT NULL DEFAULT 'unknown'
        CHECK (cost_accuracy IN ('provider_reported', 'contract_calculated', 'estimated', 'unknown')),
    ADD COLUMN cost_status text NOT NULL DEFAULT 'final' CHECK (cost_status IN ('pending', 'final', 'unavailable')),
    ADD COLUMN pricing_profile text NOT NULL DEFAULT '' CHECK (length(pricing_profile) <= 255),
    ADD COLUMN pricing_version text NOT NULL DEFAULT '' CHECK (length(pricing_version) <= 100),
    ADD COLUMN pricing_effective_at timestamptz,
    ADD COLUMN billing_unit text NOT NULL DEFAULT '' CHECK (length(billing_unit) <= 100),
    ADD COLUMN billable_quantity numeric(20,8) NOT NULL DEFAULT 0 CHECK (billable_quantity >= 0),
    ADD COLUMN unit_rate_usd numeric(18,8) NOT NULL DEFAULT 0 CHECK (unit_rate_usd >= 0),
    ADD COLUMN pricing_features jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(pricing_features) = 'object'),
    ADD COLUMN input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    ADD COLUMN output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    ADD COLUMN reasoning_tokens bigint NOT NULL DEFAULT 0 CHECK (reasoning_tokens >= 0),
    ADD COLUMN cached_read_tokens bigint NOT NULL DEFAULT 0 CHECK (cached_read_tokens >= 0),
    ADD COLUMN cached_write_tokens bigint NOT NULL DEFAULT 0 CHECK (cached_write_tokens >= 0),
    ADD COLUMN audio_input_tokens bigint NOT NULL DEFAULT 0 CHECK (audio_input_tokens >= 0),
    ADD COLUMN audio_output_tokens bigint NOT NULL DEFAULT 0 CHECK (audio_output_tokens >= 0),
    ADD COLUMN total_tokens bigint NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
    ADD COLUMN input_cost_usd numeric(24,12) NOT NULL DEFAULT 0 CHECK (input_cost_usd >= 0),
    ADD COLUMN output_cost_usd numeric(24,12) NOT NULL DEFAULT 0 CHECK (output_cost_usd >= 0),
    ADD COLUMN reasoning_cost_usd numeric(24,12) NOT NULL DEFAULT 0 CHECK (reasoning_cost_usd >= 0),
    ADD COLUMN total_cost_usd numeric(24,12) NOT NULL DEFAULT 0 CHECK (total_cost_usd >= 0),
    ADD COLUMN audio_input_ms bigint NOT NULL DEFAULT 0 CHECK (audio_input_ms >= 0),
    ADD COLUMN audio_output_ms bigint NOT NULL DEFAULT 0 CHECK (audio_output_ms >= 0),
    ADD COLUMN processed_audio_seconds numeric(20,8) NOT NULL DEFAULT 0 CHECK (processed_audio_seconds >= 0),
    ADD COLUMN billable_audio_seconds numeric(20,8) NOT NULL DEFAULT 0 CHECK (billable_audio_seconds >= 0),
    ADD COLUMN audio_channels integer NOT NULL DEFAULT 1 CHECK (audio_channels > 0),
    ADD COLUMN characters bigint NOT NULL DEFAULT 0 CHECK (characters >= 0),
    ADD COLUMN provider_credits numeric(20,8) NOT NULL DEFAULT 0 CHECK (provider_credits >= 0),
    ADD COLUMN open_ms bigint NOT NULL DEFAULT 0 CHECK (open_ms >= 0),
    ADD COLUMN first_byte_ms bigint NOT NULL DEFAULT 0 CHECK (first_byte_ms >= 0),
    ADD COLUMN total_ms bigint NOT NULL DEFAULT 0 CHECK (total_ms >= 0),
    ADD COLUMN provider_ms bigint NOT NULL DEFAULT 0 CHECK (provider_ms >= 0),
    ADD COLUMN bytes_in bigint NOT NULL DEFAULT 0 CHECK (bytes_in >= 0),
    ADD COLUMN bytes_out bigint NOT NULL DEFAULT 0 CHECK (bytes_out >= 0),
    ADD COLUMN event_count bigint NOT NULL DEFAULT 0 CHECK (event_count >= 0),
    ADD COLUMN cost_reconciled_at timestamptz;

UPDATE inference_requests r SET
    request_id = CASE WHEN r.capability = 'realtime' THEN r.provider_request_id ELSE r.id::text END,
    provider_request_id = CASE WHEN r.capability = 'realtime' THEN NULL ELSE r.provider_request_id END,
    cost_source = CASE WHEN r.capability = 'realtime' THEN '' ELSE 'provider' END,
    cost_accuracy = CASE r.cost_state WHEN 'reported' THEN 'provider_reported'
                                      WHEN 'none' THEN 'contract_calculated' ELSE 'unknown' END,
    cost_status = CASE WHEN r.capability = 'realtime' THEN 'unavailable'
                       WHEN r.cost_state = 'unknown' THEN 'pending' ELSE 'final' END,
    total_cost_usd = COALESCE(r.cost_usd, 0),
    total_ms = COALESCE(r.duration_ms, 0),
    input_tokens = COALESCE(u.input_tokens, 0),
    output_tokens = COALESCE(u.output_tokens, 0),
    reasoning_tokens = COALESCE(u.reasoning_tokens, 0),
    cached_read_tokens = COALESCE(u.cached_read_tokens, 0),
    cached_write_tokens = COALESCE(u.cached_write_tokens, 0),
    audio_input_tokens = COALESCE(u.input_audio_tokens, 0),
    audio_output_tokens = COALESCE(u.output_audio_tokens, 0),
    total_tokens = COALESCE(u.input_tokens, 0) + COALESCE(u.output_tokens, 0),
    audio_input_ms = COALESCE(u.input_audio_ms, 0),
    audio_output_ms = COALESCE(u.output_audio_ms, 0),
    input_cost_usd = COALESCE(u.input_cost_usd, 0),
    output_cost_usd = COALESCE(u.output_cost_usd, 0)
FROM (
    SELECT request_id,
        sum(quantity) FILTER (WHERE meter = 'input_tokens')        AS input_tokens,
        sum(quantity) FILTER (WHERE meter = 'output_tokens')       AS output_tokens,
        sum(quantity) FILTER (WHERE meter = 'reasoning_tokens')    AS reasoning_tokens,
        sum(quantity) FILTER (WHERE meter = 'cached_read_tokens')  AS cached_read_tokens,
        sum(quantity) FILTER (WHERE meter = 'cached_write_tokens') AS cached_write_tokens,
        sum(quantity) FILTER (WHERE meter = 'input_audio_tokens')  AS input_audio_tokens,
        sum(quantity) FILTER (WHERE meter = 'output_audio_tokens') AS output_audio_tokens,
        sum(quantity) FILTER (WHERE meter = 'input_audio_ms')      AS input_audio_ms,
        sum(quantity) FILTER (WHERE meter = 'output_audio_ms')     AS output_audio_ms,
        sum(cost_usd) FILTER (WHERE meter = 'input_tokens')        AS input_cost_usd,
        sum(cost_usd) FILTER (WHERE meter = 'output_tokens')       AS output_cost_usd
    FROM inference_usage GROUP BY request_id
) u
WHERE u.request_id = r.id;

-- Requests with no meter lines were not covered by the join above.
UPDATE inference_requests r SET
    request_id = CASE WHEN r.capability = 'realtime' THEN r.provider_request_id ELSE r.id::text END,
    provider_request_id = CASE WHEN r.capability = 'realtime' THEN NULL ELSE r.provider_request_id END,
    cost_source = CASE WHEN r.capability = 'realtime' THEN '' ELSE 'provider' END,
    cost_accuracy = CASE r.cost_state WHEN 'reported' THEN 'provider_reported'
                                      WHEN 'none' THEN 'contract_calculated' ELSE 'unknown' END,
    cost_status = CASE WHEN r.capability = 'realtime' THEN 'unavailable'
                       WHEN r.cost_state = 'unknown' THEN 'pending' ELSE 'final' END,
    total_cost_usd = COALESCE(r.cost_usd, 0),
    total_ms = COALESCE(r.duration_ms, 0)
WHERE r.request_id IS NULL;

ALTER TABLE inference_requests
    ALTER COLUMN request_id SET NOT NULL,
    ADD CONSTRAINT inference_requests_request_id_key UNIQUE (request_id),
    ADD CONSTRAINT inference_requests_request_id_check CHECK (length(request_id) BETWEEN 1 AND 255);

DROP INDEX IF EXISTS inference_requests_unknown_cost_idx;
CREATE INDEX inference_requests_pending_cost_idx
    ON inference_requests(created_at)
    WHERE cost_status = 'pending';

ALTER TABLE inference_requests RENAME COLUMN provider_report TO provider_usage;
ALTER TABLE inference_requests
    DROP CONSTRAINT inference_requests_cost_known_check,
    DROP COLUMN cost_usd,
    DROP COLUMN cost_state,
    DROP COLUMN completed_at,
    DROP COLUMN duration_ms;

DROP TABLE inference_usage;
