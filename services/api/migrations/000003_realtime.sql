-- +goose Up
-- Realtime speech-to-speech usage (feature 2026-07-27-realtime-voice-host, T5.E).
--
-- The realtime host bills as a single provider request per session segment,
-- so it needs its own capability.
-- The two legacy speech capability values are deliberately kept legal:
-- historical rows billed before the realtime cutover must stay queryable
-- forever. New writes for those legacy values are rejected at the application
-- layer, not by this constraint.
ALTER TABLE inference_requests
    DROP CONSTRAINT inference_requests_capability_check;

ALTER TABLE inference_requests
    ADD CONSTRAINT inference_requests_capability_check
    CHECK (capability IN ('completion', 'stt', 'tts', 'realtime'));

-- +goose Down
ALTER TABLE inference_requests
    DROP CONSTRAINT inference_requests_capability_check;

ALTER TABLE inference_requests
    ADD CONSTRAINT inference_requests_capability_check
    CHECK (capability IN ('completion', 'stt', 'tts'));
