-- +goose Up
CREATE TABLE inference_requests (
    id uuid PRIMARY KEY,
    request_id text NOT NULL UNIQUE CHECK (length(request_id) BETWEEN 1 AND 255),
    bifrost_request_id text NOT NULL DEFAULT '' CHECK (length(bifrost_request_id) <= 255),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id uuid REFERENCES auth_sessions(id) ON DELETE SET NULL,
    thread_id uuid,
    capability text NOT NULL CHECK (capability IN ('completion', 'stt', 'tts')),
    path text NOT NULL CHECK (path IN ('bifrost', 'direct')),
    provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 100),
    model_requested text NOT NULL DEFAULT '' CHECK (length(model_requested) <= 255),
    model_resolved text NOT NULL DEFAULT '' CHECK (length(model_resolved) <= 255),
    status text NOT NULL CHECK (status IN ('ok', 'error', 'canceled')),
    error_code text NOT NULL DEFAULT '' CHECK (length(error_code) <= 100),

    cost_source text NOT NULL DEFAULT ''
        CHECK (cost_source IN ('', 'bifrost', 'local')),
    cost_accuracy text NOT NULL DEFAULT 'unknown'
        CHECK (cost_accuracy IN ('provider_reported', 'contract_calculated', 'estimated', 'unknown')),
    cost_status text NOT NULL DEFAULT 'final'
        CHECK (cost_status IN ('pending', 'final', 'unavailable')),
    pricing_profile text NOT NULL DEFAULT '' CHECK (length(pricing_profile) <= 255),
    pricing_version text NOT NULL DEFAULT '' CHECK (length(pricing_version) <= 100),
    pricing_effective_at timestamptz,
    billing_unit text NOT NULL DEFAULT '' CHECK (length(billing_unit) <= 100),
    billable_quantity numeric(20,8) NOT NULL DEFAULT 0 CHECK (billable_quantity >= 0),
    unit_rate_usd numeric(18,8) NOT NULL DEFAULT 0 CHECK (unit_rate_usd >= 0),
    pricing_features jsonb NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(pricing_features) = 'object'),

    input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    reasoning_tokens bigint NOT NULL DEFAULT 0 CHECK (reasoning_tokens >= 0),
    cached_read_tokens bigint NOT NULL DEFAULT 0 CHECK (cached_read_tokens >= 0),
    cached_write_tokens bigint NOT NULL DEFAULT 0 CHECK (cached_write_tokens >= 0),
    audio_input_tokens bigint NOT NULL DEFAULT 0 CHECK (audio_input_tokens >= 0),
    audio_output_tokens bigint NOT NULL DEFAULT 0 CHECK (audio_output_tokens >= 0),
    total_tokens bigint NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),

    input_cost_usd numeric(18,8) NOT NULL DEFAULT 0 CHECK (input_cost_usd >= 0),
    output_cost_usd numeric(18,8) NOT NULL DEFAULT 0 CHECK (output_cost_usd >= 0),
    reasoning_cost_usd numeric(18,8) NOT NULL DEFAULT 0 CHECK (reasoning_cost_usd >= 0),
    total_cost_usd numeric(18,8) NOT NULL DEFAULT 0 CHECK (total_cost_usd >= 0),

    audio_input_ms bigint NOT NULL DEFAULT 0 CHECK (audio_input_ms >= 0),
    audio_output_ms bigint NOT NULL DEFAULT 0 CHECK (audio_output_ms >= 0),
    processed_audio_seconds numeric(20,8) NOT NULL DEFAULT 0 CHECK (processed_audio_seconds >= 0),
    billable_audio_seconds numeric(20,8) NOT NULL DEFAULT 0 CHECK (billable_audio_seconds >= 0),
    audio_channels integer NOT NULL DEFAULT 1 CHECK (audio_channels > 0),
    characters bigint NOT NULL DEFAULT 0 CHECK (characters >= 0),
    provider_credits numeric(20,8) NOT NULL DEFAULT 0 CHECK (provider_credits >= 0),

    open_ms bigint NOT NULL DEFAULT 0 CHECK (open_ms >= 0),
    first_byte_ms bigint NOT NULL DEFAULT 0 CHECK (first_byte_ms >= 0),
    total_ms bigint NOT NULL DEFAULT 0 CHECK (total_ms >= 0),
    provider_ms bigint NOT NULL DEFAULT 0 CHECK (provider_ms >= 0),
    bytes_in bigint NOT NULL DEFAULT 0 CHECK (bytes_in >= 0),
    bytes_out bigint NOT NULL DEFAULT 0 CHECK (bytes_out >= 0),
    event_count bigint NOT NULL DEFAULT 0 CHECK (event_count >= 0),
    cost_reconciled_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX inference_requests_user_time_idx
    ON inference_requests(user_id, created_at DESC);
CREATE INDEX inference_requests_thread_idx
    ON inference_requests(user_id, thread_id, created_at DESC)
    WHERE thread_id IS NOT NULL;
CREATE INDEX inference_requests_pending_cost_idx
    ON inference_requests(created_at)
    WHERE path = 'bifrost' AND cost_status = 'pending';
CREATE INDEX inference_requests_created_brin
    ON inference_requests USING brin(created_at);

-- +goose Down
DROP TABLE IF EXISTS inference_requests;
