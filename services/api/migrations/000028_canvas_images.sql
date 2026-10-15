-- +goose Up
ALTER TABLE inference_requests DROP CONSTRAINT inference_requests_capability_check;
ALTER TABLE inference_requests ADD CONSTRAINT inference_requests_capability_check
    CHECK (capability IN ('completion', 'stt', 'tts', 'realtime', 'decision', 'image'));
ALTER TABLE inference_requests ADD COLUMN reserved_cost_usd numeric(24,12)
    CHECK (reserved_cost_usd IS NULL OR reserved_cost_usd >= 0);
COMMENT ON COLUMN inference_requests.reserved_cost_usd IS
    'Admission reservation only, never an actual charge. Pending rows count it toward limits.';

-- +goose Down
-- A rollback must not silently destroy paid image history.
-- +goose StatementBegin
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM inference_requests WHERE capability = 'image') THEN
        RAISE EXCEPTION 'image ledger entries exist; retain this migration until they are archived';
    END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE inference_requests DROP COLUMN reserved_cost_usd;
ALTER TABLE inference_requests DROP CONSTRAINT inference_requests_capability_check;
ALTER TABLE inference_requests ADD CONSTRAINT inference_requests_capability_check
    CHECK (capability IN ('completion', 'stt', 'tts', 'realtime', 'decision'));
