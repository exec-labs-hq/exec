-- +goose Up
-- Extend inference_requests capability and status checks for gateway audio
-- generation and transcription. Usage units (seconds, characters) are already
-- accepted by inference_usage.unit free-text validation.
ALTER TABLE inference_requests DROP CONSTRAINT inference_requests_capability_check;
ALTER TABLE inference_requests ADD CONSTRAINT inference_requests_capability_check
    CHECK (capability IN ('completion', 'stt', 'tts', 'realtime', 'decision', 'image', 'music', 'voice', 'sfx', 'transcribe'));

ALTER TABLE inference_requests DROP CONSTRAINT inference_requests_status_check;
ALTER TABLE inference_requests ADD CONSTRAINT inference_requests_status_check
    CHECK (status IN ('ok', 'partial', 'error', 'canceled', 'pending'));

-- +goose Down
-- A rollback must not silently destroy paid audio ledger history.
-- +goose StatementBegin
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM inference_requests WHERE capability IN ('music', 'voice', 'sfx', 'transcribe') OR status = 'partial') THEN
        RAISE EXCEPTION 'audio ledger entries exist; retain this migration until they are archived';
    END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE inference_requests DROP CONSTRAINT inference_requests_status_check;
ALTER TABLE inference_requests ADD CONSTRAINT inference_requests_status_check
    CHECK (status IN ('ok', 'error', 'canceled', 'pending'));

ALTER TABLE inference_requests DROP CONSTRAINT inference_requests_capability_check;
ALTER TABLE inference_requests ADD CONSTRAINT inference_requests_capability_check
    CHECK (capability IN ('completion', 'stt', 'tts', 'realtime', 'decision', 'image'));
