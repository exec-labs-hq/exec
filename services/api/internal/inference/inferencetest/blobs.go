package inferencetest

import (
	"context"
	"strconv"
	"sync"
	"time"

	"github.com/exec/api/internal/inference"
)

// MediaBlobs is an in-memory inference.MediaBlobStore with the same rules as the database one:
// rows are bound to a claim and immutable.
type MediaBlobs struct {
	// PutErr, when set, fails every Put.
	PutErr error

	mu              sync.Mutex
	blobs           map[string]inference.MediaBlob
	puts            int
	lastPutDeadline time.Time
	hasPutDeadline  bool
}

var _ inference.MediaBlobStore = (*MediaBlobs)(nil)

func blobID(owner inference.Owner, key, claim string, ordinal int) string {
	return owner.UserID + "|" + key + "|" + claim + "|" + strconv.Itoa(ordinal)
}

func (s *MediaBlobs) Put(ctx context.Context, owner inference.Owner, key, claim string, blob inference.MediaBlob) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lastPutDeadline, s.hasPutDeadline = ctx.Deadline()
	if err := ctx.Err(); err != nil {
		return err
	}
	if s.PutErr != nil {
		return s.PutErr
	}
	if s.blobs == nil {
		s.blobs = map[string]inference.MediaBlob{}
	}
	stored := blob
	stored.Content = append([]byte(nil), blob.Content...)
	s.blobs[blobID(owner, key, claim, blob.Ordinal)] = stored
	s.puts++
	return nil
}

func (s *MediaBlobs) Get(ctx context.Context, owner inference.Owner, key, claim string, ordinal int) (inference.MediaBlob, error) {
	if err := ctx.Err(); err != nil {
		return inference.MediaBlob{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	blob, ok := s.blobs[blobID(owner, key, claim, ordinal)]
	if !ok {
		return inference.MediaBlob{}, inference.ErrBlobNotFound
	}
	out := blob
	out.Content = append([]byte(nil), blob.Content...)
	return out, nil
}

// Puts is how many images were stored.
func (s *MediaBlobs) Puts() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.puts
}

// LastPutDeadline returns the context deadline observed by the most recent Put call.
func (s *MediaBlobs) LastPutDeadline() (time.Time, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.lastPutDeadline, s.hasPutDeadline
}

// Tamper flips one byte of every stored blob at ordinal without changing its byte length.
func (s *MediaBlobs) Tamper(ordinal int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, blob := range s.blobs {
		if blob.Ordinal == ordinal && len(blob.Content) > 0 {
			corrupted := append([]byte(nil), blob.Content...)
			corrupted[0] ^= 0xff
			blob.Content = corrupted
			s.blobs[id] = blob
		}
	}
}

// Forget drops everything, as if the rows had expired.
func (s *MediaBlobs) Forget() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.blobs = nil
}
