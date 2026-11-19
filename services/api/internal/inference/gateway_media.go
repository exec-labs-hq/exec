package inference

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"
)

const ImageCallBudget = 150 * time.Second

var imageCallBudget = ImageCallBudget

func (g *Gateway) ImageModels(ctx context.Context) ([]ImageModel, error) {
	models := []ImageModel{}
	for _, name := range g.registry.Names() {
		provider, _ := g.registry.Lookup(name)
		if provider.ImageCatalog == nil {
			continue
		}
		listed, err := provider.ImageCatalog.ImageModels(ctx)
		if err != nil {
			return nil, g.failure(ModelRef{Provider: name}, err)
		}
		for _, model := range listed {
			ref, err := ParseModelRef(model.Ref, name)
			if err != nil || !g.policy.Allows(ref) {
				continue
			}
			model.Ref = ref.String()
			models = append(models, model)
		}
	}
	return models, nil
}

// GenerateImageOnce isolates image keys from decisions while using the same
// durable claims. An interrupted purchase is never silently sent again.
func (g *Gateway) GenerateImageOnce(ctx context.Context, owner Owner, key string, request ImageRequest) (ImageResponse, bool, error) {
	if g.idem == nil {
		return ImageResponse{}, false, &Error{Kind: KindMeteringUnavailable}
	}
	if !validIdempotencyKey(key) {
		return ImageResponse{}, false, invalid("invalid idempotency key")
	}
	if err := owner.validate(); err != nil {
		return ImageResponse{}, false, err
	}
	if request.N == 0 {
		request.N = 1
	}
	if err := request.Validate(); err != nil {
		return ImageResponse{}, false, err
	}
	ref, provider, err := g.route(request.Model, func(p Provider) bool { return p.Images != nil && p.ImageCatalog != nil })
	if err != nil {
		return ImageResponse{}, false, err
	}
	encoded, err := json.Marshal(request)
	if err != nil {
		return ImageResponse{}, false, &Error{Kind: KindInternal, Err: err}
	}
	digest := sha256.Sum256(append([]byte("image:"), encoded...))
	// Hash the caller key to stay within the existing database column bounds.
	keyHash := sha256.Sum256([]byte(key))
	imageKey := "image:" + hex.EncodeToString(keyHash[:])
	claim, err := g.idem.Claim(ctx, owner, imageKey, hex.EncodeToString(digest[:]))
	if err != nil {
		return ImageResponse{}, false, &Error{Kind: KindMeteringUnavailable, Err: err}
	}
	switch claim.State {
	case ClaimReplay:
		response, err := g.replayImages(ctx, owner, imageKey, claim.Response)
		if err != nil {
			// The key is paid and complete: say so loudly instead of buying again.
			g.logger.ErrorContext(ctx, "paid images could not be replayed", "user_id", owner.UserID, "error", err)
			return ImageResponse{}, false, &Error{Kind: KindInternal, Err: err}
		}
		return response, true, nil
	case ClaimInProgress:
		return ImageResponse{}, false, &Error{Kind: KindIdempotencyInProgress, RetryAfter: inProgressRetryAfter}
	case ClaimMismatch:
		return ImageResponse{}, false, &Error{Kind: KindIdempotencyMismatch}
	case ClaimOutcomeUnknown:
		return ImageResponse{}, false, &Error{Kind: KindIdempotencyOutcomeUnknown}
	case ClaimAcquired:
	default:
		return ImageResponse{}, false, &Error{Kind: KindInternal, Err: errors.New("invalid claim state")}
	}
	callCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), imageCallBudget)
	unregister := context.AfterFunc(g.stopping, cancel)
	defer unregister()
	defer cancel()
	response, purchased, err := g.generateImage(callCtx, owner, request, ref, provider)
	if err != nil && len(response.Images) > 0 {
		// A settled batch can retain usable outputs even when sibling calls failed.
		// Complete records this explicit partial response, so replay never buys again.
		response.Status = "partial"
		response.Requested = request.N
		response.FailureCode = AsError(err).Kind
		err = nil
	}
	claimErr := err
	if err != nil && purchased {
		claimErr = &Error{Kind: KindBadResponse}
	}
	// Bytes first, record second: the record may only name images that are already stored.
	var recorded any = response
	if claimErr == nil && g.blobs != nil && !g.readOnlyBlobs && len(response.Images) > 0 {
		if manifest, ok := g.persistImages(callCtx, owner, imageKey, claim.Token, response); ok {
			recorded = manifest
		}
	}
	g.settleClaim(callCtx, owner, imageKey, claim.Token, recorded, claimErr)
	return response, false, err
}
