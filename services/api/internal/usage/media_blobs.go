package usage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"

	"github.com/exec/api/internal/inference"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var _ inference.MediaBlobStore = (*Repository)(nil)

// Put stores one image for a claim that is still live. The insert selects from the idempotency
// record, so a claim that expired, was released or was taken over writes nothing. Rows are
// immutable: storing the same bytes again succeeds, different bytes under the same slot fail.
func (r *Repository) Put(ctx context.Context, owner inference.Owner, key, claim string, blob inference.MediaBlob) error {
	claimID, err := uuid.Parse(claim)
	if err != nil {
		return errors.New("media blob claim must be a UUID")
	}
	sum := sha256.Sum256(blob.Content)
	digest := hex.EncodeToString(sum[:])
	tag, err := r.pool.Exec(ctx, `
		INSERT INTO media_blobs(user_id, idempotency_key, claim_id, ordinal, media_type, sha256, size_bytes, content)
		SELECT user_id, idempotency_key, claim_id, $4, $5, $6, $7, $8
		FROM inference_idempotency
		WHERE user_id = $1 AND idempotency_key = $2 AND claim_id = $3 AND state IN ('pending', 'unknown')
		ON CONFLICT DO NOTHING`,
		owner.UserID, key, claimID, blob.Ordinal, blob.MediaType, digest, len(blob.Content), blob.Content)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 1 {
		return nil
	}
	// Nothing inserted: either the same image is already stored, or the claim is no longer ours.
	var stored string
	err = r.pool.QueryRow(ctx, `
		SELECT sha256 FROM media_blobs
		WHERE user_id = $1 AND idempotency_key = $2 AND claim_id = $3 AND ordinal = $4`,
		owner.UserID, key, claimID, blob.Ordinal).Scan(&stored)
	if errors.Is(err, pgx.ErrNoRows) {
		return errClaimLost
	}
	if err != nil {
		return err
	}
	if stored != digest {
		return errors.New("media blob slot already holds different bytes")
	}
	return nil
}

// Get returns one stored image of a claim that is still the record's claim. Expiry belongs to the
// idempotency record, so an expired answer reads as missing even before pruning removes it.
func (r *Repository) Get(ctx context.Context, owner inference.Owner, key, claim string, ordinal int) (inference.MediaBlob, error) {
	claimID, err := uuid.Parse(claim)
	if err != nil {
		return inference.MediaBlob{}, errors.New("media blob claim must be a UUID")
	}
	blob := inference.MediaBlob{Ordinal: ordinal}
	err = r.pool.QueryRow(ctx, `
		SELECT b.media_type, b.content
		FROM media_blobs b
		JOIN inference_idempotency i ON i.user_id = b.user_id AND i.idempotency_key = b.idempotency_key
		WHERE b.user_id = $1 AND b.idempotency_key = $2 AND b.claim_id = $3 AND b.ordinal = $4
			AND i.claim_id = b.claim_id AND i.expires_at > now()`,
		owner.UserID, key, claimID, ordinal).Scan(&blob.MediaType, &blob.Content)
	if errors.Is(err, pgx.ErrNoRows) {
		return inference.MediaBlob{}, inference.ErrBlobNotFound
	}
	return blob, err
}
