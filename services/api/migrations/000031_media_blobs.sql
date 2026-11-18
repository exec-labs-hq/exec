-- +goose Up
-- Generated image bytes, written before the paid answer is committed for replay.
--
-- A replayable image answer used to carry every image as base64 inside the jsonb `response` of
-- inference_idempotency. The bytes now live here, one row per image, and the idempotency record
-- keeps a small manifest. Rows are immutable and are bound to the claim that wrote them, so a
-- claim taken over after expiry can never read another attempt's bytes. They share the lifetime of
-- the idempotency record, which is the only place expiry is decided: the foreign key removes them
-- with it, which is how the 24 hour retention is enforced and how a released claim leaves nothing
-- behind. Reads join the record, so an expired answer never serves bytes before it is pruned.
CREATE TABLE media_blobs (
    user_id text NOT NULL,
    idempotency_key text NOT NULL,
    claim_id uuid NOT NULL,
    ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 3),
    media_type text NOT NULL CHECK (length(media_type) BETWEEN 1 AND 64),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes integer NOT NULL CHECK (size_bytes > 0),
    content bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, idempotency_key, claim_id, ordinal),
    FOREIGN KEY (user_id, idempotency_key)
        REFERENCES inference_idempotency (user_id, idempotency_key) ON DELETE CASCADE,
    CHECK (size_bytes = octet_length(content))
);

-- +goose StatementBegin
CREATE FUNCTION media_blobs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'media_blobs rows are immutable';
END $$;
-- +goose StatementEnd

CREATE TRIGGER media_blobs_no_update BEFORE UPDATE ON media_blobs
    FOR EACH ROW EXECUTE FUNCTION media_blobs_immutable();

-- +goose Down
-- Blobs belong to the 24 hour replay window of paid answers, so dropping them loses nothing that
-- outlives that window.
DROP TRIGGER IF EXISTS media_blobs_no_update ON media_blobs;
DROP FUNCTION IF EXISTS media_blobs_immutable();
DROP TABLE IF EXISTS media_blobs;
