package usage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/exec/api/internal/inference"
)

const blobStoreKey = "image:0123456789abcdef0123456789abcdef"

func blobCount(t *testing.T, ctx context.Context, r *Repository, userID string) int {
	t.Helper()
	var n int
	if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM media_blobs WHERE user_id = $1`, userID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestMediaBlobsAreFencedImmutableScopedAndLeaveWithTheirRecord(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	owner := inference.Owner{UserID: userID}
	claim, err := repo.Claim(ctx, owner, blobStoreKey, digestA)
	if err != nil || claim.State != inference.ClaimAcquired {
		t.Fatalf("claim = %+v %v", claim, err)
	}
	first := inference.MediaBlob{Ordinal: 0, MediaType: "image/png", Content: []byte("first image bytes")}
	second := inference.MediaBlob{Ordinal: 1, MediaType: "image/jpeg", Content: []byte("second image bytes")}
	for _, blob := range []inference.MediaBlob{first, second} {
		if err := repo.Put(ctx, owner, blobStoreKey, claim.Token, blob); err != nil {
			t.Fatalf("put %d: %v", blob.Ordinal, err)
		}
	}
	// The same bytes again are a no-op. Different bytes in the same slot are refused.
	if err := repo.Put(ctx, owner, blobStoreKey, claim.Token, first); err != nil {
		t.Fatalf("idempotent put: %v", err)
	}
	changed := first
	changed.Content = []byte("other bytes")
	if err := repo.Put(ctx, owner, blobStoreKey, claim.Token, changed); err == nil {
		t.Fatal("a stored image must not be replaced")
	}
	// Only the live holder of the claim may write.
	if err := repo.Put(ctx, owner, blobStoreKey, "00000000-0000-4000-8000-000000000000",
		inference.MediaBlob{Ordinal: 2, MediaType: "image/png", Content: []byte("x")}); !errors.Is(err, errClaimLost) {
		t.Fatalf("a claim that is not ours writes nothing: %v", err)
	}
	// The bytes read back exactly, and only for the claim and the user that wrote them.
	got, err := repo.Get(ctx, owner, blobStoreKey, claim.Token, 1)
	if err != nil || got.MediaType != "image/jpeg" || !bytes.Equal(got.Content, second.Content) {
		t.Fatalf("get = %+v %v", got, err)
	}
	if _, err := repo.Get(ctx, inference.Owner{UserID: userID + "x"}, blobStoreKey, claim.Token, 1); !errors.Is(err, inference.ErrBlobNotFound) {
		t.Fatalf("another user reads nothing: %v", err)
	}
	if _, err := repo.Get(ctx, owner, blobStoreKey, "00000000-0000-4000-8000-000000000000", 1); !errors.Is(err, inference.ErrBlobNotFound) {
		t.Fatalf("another claim reads nothing: %v", err)
	}
	// Rows are immutable at the database, not just in this code.
	if _, err := pool.Exec(ctx, `UPDATE media_blobs SET media_type = 'image/gif' WHERE user_id = $1`, userID); err == nil {
		t.Fatal("the database must refuse to rewrite a stored image")
	}

	// Completing the record keeps the bytes for replay.
	if err := repo.Complete(ctx, owner, blobStoreKey, claim.Token, []byte(`{"id":"gen-1"}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Get(ctx, owner, blobStoreKey, claim.Token, 0); err != nil {
		t.Fatalf("a completed record still has its bytes: %v", err)
	}
	if err := repo.Put(ctx, owner, blobStoreKey, claim.Token, inference.MediaBlob{Ordinal: 2, MediaType: "image/png", Content: []byte("late")}); !errors.Is(err, errClaimLost) {
		t.Fatalf("nothing is added after the answer is committed: %v", err)
	}

	// Expiry of the record removes its bytes: the next claim prunes it and the foreign key cascades.
	if _, err := pool.Exec(ctx, `UPDATE inference_idempotency SET expires_at = now() - interval '1 second' WHERE user_id = $1`, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Get(ctx, owner, blobStoreKey, claim.Token, 0); !errors.Is(err, inference.ErrBlobNotFound) {
		t.Fatalf("an expired record's bytes read as missing before pruning: %v", err)
	}
	if _, err := repo.Claim(ctx, owner, "image:another-key-0123456789abcdef", digestB); err != nil {
		t.Fatal(err)
	}
	if n := blobCount(t, ctx, repo, userID); n != 0 {
		t.Fatalf("pruning the record left %d blobs behind", n)
	}
}

func TestAReleasedClaimLeavesNoBlobsBehind(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	owner := inference.Owner{UserID: userID}
	claim, err := repo.Claim(ctx, owner, blobStoreKey, digestA)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.Put(ctx, owner, blobStoreKey, claim.Token, inference.MediaBlob{Ordinal: 0, MediaType: "image/png", Content: []byte("bytes")}); err != nil {
		t.Fatal(err)
	}
	if err := repo.Release(ctx, owner, blobStoreKey, claim.Token); err != nil {
		t.Fatal(err)
	}
	if n := blobCount(t, ctx, repo, userID); n != 0 {
		t.Fatalf("release left %d blobs", n)
	}
}

func TestExpiredIdempotencyTakeoverPurgesPriorMediaBlobs(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	owner := inference.Owner{UserID: userID}
	claim, err := repo.Claim(ctx, owner, blobStoreKey, digestA)
	if err != nil || claim.State != inference.ClaimAcquired {
		t.Fatalf("initial claim = %+v %v", claim, err)
	}
	for ordinal := range 2 {
		if err := repo.Put(ctx, owner, blobStoreKey, claim.Token, inference.MediaBlob{
			Ordinal: ordinal, MediaType: "image/png", Content: []byte("expired-claim-bytes"),
		}); err != nil {
			t.Fatalf("put %d: %v", ordinal, err)
		}
	}
	if err := repo.Complete(ctx, owner, blobStoreKey, claim.Token, []byte(`{"id":"gen-expired"}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE inference_idempotency SET expires_at = now() - interval '1 second'
		WHERE user_id = $1 AND idempotency_key = $2`, userID, blobStoreKey); err != nil {
		t.Fatal(err)
	}
	// Saturate pruneExpired's bounded batch with older expired keys so claimOnce hits the
	// in-place expired-key takeover path on blobStoreKey.
	for i := range pruneBatch {
		olderKey := fmt.Sprintf("image:older-expired-key-%010d", i)
		if _, err := pool.Exec(ctx, `
			INSERT INTO inference_idempotency(user_id, idempotency_key, request_digest, claim_id, state, claimed_at, expires_at)
			VALUES ($1, $2, $3, gen_random_uuid(), 'pending', now() - interval '25 hours', now() - interval '2 minutes')`,
			userID, olderKey, digestA); err != nil {
			t.Fatal(err)
		}
	}
	fresh, err := repo.Claim(ctx, owner, blobStoreKey, digestB)
	if err != nil || fresh.State != inference.ClaimAcquired {
		t.Fatalf("takeover claim = %+v %v", fresh, err)
	}
	if n := blobCount(t, ctx, repo, userID); n != 0 {
		t.Fatalf("expired takeover left %d stale media_blobs rows behind", n)
	}
}
