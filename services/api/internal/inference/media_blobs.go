package inference

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
)

// MediaBlobStore keeps the bytes of generated images, durably, for the replay window.
//
// The gateway writes every image here before it commits the paid answer to the idempotency record,
// so the record only ever names bytes that already exist. Rows are immutable and belong to the
// claim that wrote them: only the live holder of a claim may write, and a replay reads with the
// claim the manifest names. They expire with the idempotency record they belong to.
type MediaBlobStore interface {
	// Put stores one image. It fails if the claim is no longer the live holder's, and storing the
	// same bytes again is a no-op.
	Put(ctx context.Context, owner Owner, key, claim string, blob MediaBlob) error
	// Get returns one stored image, or ErrBlobNotFound once it has expired or never existed.
	Get(ctx context.Context, owner Owner, key, claim string, ordinal int) (MediaBlob, error)
}

// ErrBlobNotFound means the store has no such image.
var ErrBlobNotFound = errors.New("media blob not found")

// MediaBlob is one generated image.
type MediaBlob struct {
	Ordinal   int
	MediaType string
	Content   []byte
}

// blobRef names one stored image inside a manifest. The digest is checked on every read.
type blobRef struct {
	Ordinal   int    `json:"ordinal"`
	MediaType string `json:"media_type"`
	SHA256    string `json:"sha256"`
	Bytes     int    `json:"bytes"`
}

// imageManifest is what the idempotency record keeps instead of the base64 images. It reads as an
// ImageResponse with no images, so a reader that predates it fails loudly instead of misreading.
type imageManifest struct {
	ImageResponse
	Claim string    `json:"claim"`
	Blobs []blobRef `json:"blobs"`
}

// persistImages writes every image to the store under a detached settleTimeout budget that still
// stops with the gateway, returning the manifest to record in its place. Any failure returns false
// and the caller records the full inline answer, so a store that is down never loses a paid result.
func (g *Gateway) persistImages(ctx context.Context, owner Owner, key, claim string, response ImageResponse) (imageManifest, bool) {
	persistCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), settleTimeout)
	unregister := context.AfterFunc(g.stopping, cancel)
	if g.stopping.Err() != nil {
		cancel()
	}
	defer unregister()
	defer cancel()
	manifest := imageManifest{ImageResponse: response, Claim: claim}
	manifest.Images = nil
	for ordinal, image := range response.Images {
		content, err := base64.StdEncoding.DecodeString(image.B64)
		if err != nil || len(content) == 0 {
			g.logger.WarnContext(persistCtx, "image bytes not stored; recording inline", "user_id", owner.UserID)
			return imageManifest{}, false
		}
		sum := sha256.Sum256(content)
		blob := MediaBlob{Ordinal: ordinal, MediaType: image.MediaType, Content: content}
		if err := g.blobs.Put(persistCtx, owner, key, claim, blob); err != nil {
			g.logger.WarnContext(persistCtx, "image bytes not stored; recording inline", "user_id", owner.UserID, "error", err)
			return imageManifest{}, false
		}
		manifest.Blobs = append(manifest.Blobs, blobRef{
			Ordinal: ordinal, MediaType: image.MediaType, SHA256: hex.EncodeToString(sum[:]), Bytes: len(content),
		})
	}
	return manifest, true
}

// replayImages rebuilds the answer a recorded claim holds, from either form: the inline answer
// every earlier version wrote, or a manifest whose bytes are read back and verified.
func (g *Gateway) replayImages(ctx context.Context, owner Owner, key string, recorded []byte) (ImageResponse, error) {
	var manifest imageManifest
	if err := json.Unmarshal(recorded, &manifest); err != nil {
		return ImageResponse{}, err
	}
	if len(manifest.Blobs) == 0 {
		return manifest.ImageResponse, nil
	}
	if g.blobs == nil {
		return ImageResponse{}, errors.New("recorded images are in the blob store, which is not configured")
	}
	response := manifest.ImageResponse
	response.Images = make([]ImageData, 0, len(manifest.Blobs))
	for _, ref := range manifest.Blobs {
		blob, err := g.blobs.Get(ctx, owner, key, manifest.Claim, ref.Ordinal)
		if err != nil {
			return ImageResponse{}, fmt.Errorf("image %d: %w", ref.Ordinal, err)
		}
		sum := sha256.Sum256(blob.Content)
		if hex.EncodeToString(sum[:]) != ref.SHA256 || len(blob.Content) != ref.Bytes {
			return ImageResponse{}, fmt.Errorf("image %d does not match its recorded digest", ref.Ordinal)
		}
		response.Images = append(response.Images, ImageData{
			MediaType: ref.MediaType, B64: base64.StdEncoding.EncodeToString(blob.Content),
		})
	}
	return response, nil
}
