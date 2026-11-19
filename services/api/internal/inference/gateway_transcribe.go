package inference

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
)

// TranscribeOnce executes one metered, idempotent speech-to-text call.
func (g *Gateway) TranscribeOnce(ctx context.Context, owner Owner, key string, request TranscribeRequest) (TranscribeResponse, bool, error) {
	if g.idem == nil {
		return TranscribeResponse{}, false, &Error{Kind: KindMeteringUnavailable}
	}
	if !validIdempotencyKey(key) {
		return TranscribeResponse{}, false, invalid("invalid idempotency key")
	}
	if err := owner.validate(); err != nil {
		return TranscribeResponse{}, false, err
	}
	if err := request.Validate(); err != nil {
		return TranscribeResponse{}, false, err
	}
	ref, provider, err := g.route(request.Model, func(p Provider) bool { return p.Transcribe != nil && p.MediaCatalog != nil })
	if err != nil {
		return TranscribeResponse{}, false, err
	}
	audioSum := sha256.Sum256(request.Audio)
	meta, err := json.Marshal(struct {
		Model    string `json:"model"`
		Language string `json:"language"`
		Format   string `json:"format"`
		AudioSHA string `json:"audio_sha"`
	}{ref.String(), request.Language, request.Format, hex.EncodeToString(audioSum[:])})
	if err != nil {
		return TranscribeResponse{}, false, &Error{Kind: KindInternal, Err: err}
	}
	digest := sha256.Sum256(append([]byte("transcribe:"), meta...))
	keyHash := sha256.Sum256([]byte(key))
	sttKey := "transcribe:" + hex.EncodeToString(keyHash[:])

	claim, err := g.idem.Claim(ctx, owner, sttKey, hex.EncodeToString(digest[:]))
	if err != nil {
		return TranscribeResponse{}, false, &Error{Kind: KindMeteringUnavailable, Err: err}
	}
	switch claim.State {
	case ClaimReplay:
		var response TranscribeResponse
		if err := json.Unmarshal(claim.Response, &response); err != nil {
			return TranscribeResponse{}, false, &Error{Kind: KindInternal, Err: err}
		}
		return response, true, nil
	case ClaimInProgress:
		return TranscribeResponse{}, false, &Error{Kind: KindIdempotencyInProgress, RetryAfter: inProgressRetryAfter}
	case ClaimMismatch:
		return TranscribeResponse{}, false, &Error{Kind: KindIdempotencyMismatch}
	case ClaimOutcomeUnknown:
		return TranscribeResponse{}, false, &Error{Kind: KindIdempotencyOutcomeUnknown}
	case ClaimAcquired:
	default:
		return TranscribeResponse{}, false, &Error{Kind: KindInternal, Err: errors.New("invalid claim state")}
	}

	callCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), audioCallBudget)
	unregister := context.AfterFunc(g.stopping, cancel)
	defer unregister()
	defer cancel()

	response, err := g.transcribe(callCtx, owner, request, ref, provider)
	g.settleClaim(callCtx, owner, sttKey, claim.Token, response, err)
	if err != nil {
		return TranscribeResponse{}, false, err
	}
	return response, false, nil
}

func (g *Gateway) transcribe(ctx context.Context, owner Owner, request TranscribeRequest, ref ModelRef, provider Provider) (TranscribeResponse, error) {
	models, err := provider.MediaCatalog.MediaModels(ctx, MediaKindTranscribe)
	if err != nil {
		return TranscribeResponse{}, &Error{Kind: KindModelUnavailable, Provider: ref.Provider}
	}
	var model *MediaModel
	for i := range models {
		if models[i].Ref == ref.Model || models[i].Ref == ref.String() {
			model = &models[i]
			break
		}
	}
	if model == nil {
		return TranscribeResponse{}, &Error{Kind: KindModelUnavailable, Provider: ref.Provider}
	}
	estimate, err := EstimateTranscribe(request, *model)
	if err != nil {
		return TranscribeResponse{}, err
	}
	m, err := g.beginEstimated(ctx, owner, OperationTranscribe, ref, request.Model, estimate)
	if err != nil {
		return TranscribeResponse{}, err
	}
	defer m.release()

	var result TranscribeResult
	var callErr error
	defer func() {
		if callErr != nil {
			failure := g.failure(ref, callErr)
			if imageUSD.MatchString(result.Usage.Cost) {
				m.finish(Outcome{
					Status: OutcomeError, Cost: CostReported, ProviderRequestID: result.ProviderRequestID,
					ModelResolved: ref.Model, Usage: result.Usage, ErrorCode: string(failure.Kind),
				})
				return
			}
			m.fail(failure, result.ProviderRequestID, ref.Model, result.Usage.Cost != "")
			return
		}
		if result.Usage.Quantity(MeterAudioSeconds) == 0 && result.DurationS > 0 {
			result.Usage.Add(MeterAudioSeconds, UnitSeconds, int64(math.Ceil(result.DurationS)), "")
		}
		resolved := result.Model
		if resolved == "" {
			resolved = ref.Model
		}
		m.succeed(result.ProviderRequestID, resolved, result.Usage)
	}()

	callReq := request
	callReq.Model = ref.Model
	result, callErr = callTranscribeProvider(m.ctx, provider.Transcribe, callReq)
	if callErr != nil {
		return TranscribeResponse{}, g.failure(ref, callErr)
	}
	words := result.Words
	if words == nil {
		words = []TranscribeWord{}
	}
	return TranscribeResponse{Language: result.Language, DurationS: result.DurationS, Words: words}, nil
}
