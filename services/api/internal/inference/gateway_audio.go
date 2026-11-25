package inference

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sync"
	"unicode/utf8"
)

type audioSettledRecord struct {
	ID    string `json:"id"`
	Model string `json:"model"`
}

// AudioSession owns a metered, idempotent audio stream. The caller must Finish and
// Close it (typically via defer) so the ledger and idempotency claim settle once.
type AudioSession struct {
	stream  AudioStream
	gateway *Gateway
	meter   *meter
	ref     ModelRef
	owner   Owner
	idemKey string
	token   string
	kind    MediaKind
	lengthS int
	textLen int
	cancel  context.CancelFunc

	mu       sync.Mutex
	started  bool
	finished bool
	close    sync.Once
}

func (s *AudioSession) ID() string          { return s.meter.entry.ID }
func (s *AudioSession) Model() string       { return s.ref.String() }
func (s *AudioSession) ContentType() string { return s.stream.ContentType() }

func (s *AudioSession) Read(p []byte) (int, error) {
	n, err := s.stream.Read(p)
	if n > 0 {
		s.mu.Lock()
		s.started = true
		s.mu.Unlock()
	}
	return n, err
}

// Finish settles the ledger and idempotency claim based on the streaming outcome.
// Passing nil marks the stream ok; passing an error after bytes started marks it partial.
func (s *AudioSession) Finish(streamErr error) {
	s.mu.Lock()
	if s.finished {
		s.mu.Unlock()
		return
	}
	s.finished = true
	started := s.started
	s.mu.Unlock()

	usage := s.stream.Usage()
	if s.kind == MediaKindMusic || s.kind == MediaKindSFX {
		if usage.Quantity(MeterAudioSeconds) == 0 && s.lengthS > 0 {
			usage.Add(MeterAudioSeconds, UnitSeconds, int64(s.lengthS), "")
		}
	} else if s.kind == MediaKindVoice && usage.Quantity(MeterInputCharacters) == 0 && s.textLen > 0 {
		usage.Add(MeterInputCharacters, UnitCharacters, int64(s.textLen), "")
	}
	reqID := s.stream.ProviderRequestID()
	resolved := s.stream.Model()
	if resolved == "" {
		resolved = s.ref.Model
	}
	if streamErr == nil {
		s.meter.succeed(reqID, resolved, usage)
		s.gateway.settleClaim(context.Background(), s.owner, s.idemKey, s.token,
			audioSettledRecord{ID: s.meter.entry.ID, Model: s.ref.String()}, nil)
		return
	}
	failure := s.gateway.failure(s.ref, streamErr)
	status := OutcomeError
	if started {
		status = OutcomePartial
	} else if failure.Kind == KindCanceled {
		status = OutcomeCanceled
	}
	cost := CostUnknown
	if imageUSD.MatchString(usage.Cost) {
		cost = CostReported
	}
	s.meter.finish(Outcome{
		Status: status, Cost: cost, ProviderRequestID: reqID, ModelResolved: resolved,
		Usage: usage, ErrorCode: string(failure.Kind),
	})
	// Once an audio stream opened, the provider may have billed it; never release the key.
	s.gateway.settleClaim(context.Background(), s.owner, s.idemKey, s.token, nil, &Error{Kind: KindBadResponse})
}

func (s *AudioSession) Close() error {
	var err error
	s.close.Do(func() {
		s.Finish(&Error{Kind: KindCanceled, Provider: s.ref.Provider})
		err = s.stream.Close()
		s.cancel()
		s.meter.release()
	})
	return err
}

func (g *Gateway) MediaModels(ctx context.Context, kind MediaKind) ([]MediaModel, error) {
	if !kind.Valid() || kind == MediaKindImage {
		return nil, invalid("unsupported media kind")
	}
	models := []MediaModel{}
	for _, name := range g.registry.Names() {
		provider, _ := g.registry.Lookup(name)
		if provider.MediaCatalog == nil {
			continue
		}
		listed, err := provider.MediaCatalog.MediaModels(ctx, kind)
		if err != nil {
			return nil, g.failure(ModelRef{Provider: name}, err)
		}
		for _, model := range listed {
			ref, err := ParseModelRef(model.Ref, name)
			if err != nil || !g.policy.Allows(ref) {
				continue
			}
			model.Ref = ref.String()
			model.Kind = kind
			models = append(models, model)
		}
	}
	return models, nil
}

// StartAudioOnce validates, admits, and opens one metered audio stream.
// Replaying a finished key returns KindAlreadySettled with the original generation ID.
func (g *Gateway) StartAudioOnce(ctx context.Context, owner Owner, key string, request AudioRequest) (*AudioSession, error) {
	if g.idem == nil {
		return nil, &Error{Kind: KindMeteringUnavailable}
	}
	if !validIdempotencyKey(key) {
		return nil, invalid("invalid idempotency key")
	}
	if err := owner.validate(); err != nil {
		return nil, err
	}
	if err := request.Validate(); err != nil {
		return nil, err
	}
	op, ok := request.Kind.Operation()
	if !ok {
		return nil, invalid("unsupported audio kind")
	}
	ref, provider, err := g.route(request.Model, func(p Provider) bool { return p.Audio != nil && p.MediaCatalog != nil })
	if err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(request)
	if err != nil {
		return nil, &Error{Kind: KindInternal, Err: err}
	}
	digest := sha256.Sum256(append([]byte("audio:"), encoded...))
	keyHash := sha256.Sum256([]byte(key))
	audioKey := "audio:" + hex.EncodeToString(keyHash[:])

	claim, err := g.idem.Claim(ctx, owner, audioKey, hex.EncodeToString(digest[:]))
	if err != nil {
		return nil, &Error{Kind: KindMeteringUnavailable, Err: err}
	}
	switch claim.State {
	case ClaimReplay:
		var settled audioSettledRecord
		_ = json.Unmarshal(claim.Response, &settled)
		return nil, &Error{Kind: KindAlreadySettled, GenerationID: settled.ID}
	case ClaimInProgress:
		return nil, &Error{Kind: KindIdempotencyInProgress, RetryAfter: inProgressRetryAfter}
	case ClaimMismatch:
		return nil, &Error{Kind: KindIdempotencyMismatch}
	case ClaimOutcomeUnknown:
		return nil, &Error{Kind: KindIdempotencyOutcomeUnknown}
	case ClaimAcquired:
	default:
		return nil, &Error{Kind: KindInternal, Err: errors.New("invalid claim state")}
	}

	releaseOrMark := func(callErr error) {
		g.settleClaim(context.Background(), owner, audioKey, claim.Token, nil, callErr)
	}
	models, err := provider.MediaCatalog.MediaModels(ctx, request.Kind)
	if err != nil {
		failure := &Error{Kind: KindModelUnavailable, Provider: ref.Provider}
		releaseOrMark(failure)
		return nil, failure
	}
	var model *MediaModel
	for i := range models {
		if models[i].Ref == ref.Model || models[i].Ref == ref.String() {
			model = &models[i]
			break
		}
	}
	if model == nil {
		failure := &Error{Kind: KindModelUnavailable, Provider: ref.Provider}
		releaseOrMark(failure)
		return nil, failure
	}
	estimate, err := EstimateAudio(&request, *model)
	if err != nil {
		releaseOrMark(err)
		return nil, err
	}
	m, err := g.beginEstimated(ctx, owner, op, ref, request.Model, estimate)
	if err != nil {
		releaseOrMark(err)
		return nil, err
	}

	// Tie upstream ctx to the caller's context AND the 210s audio budget so a client
	// disconnect immediately cancels upstream generation.
	callCtx, cancel := context.WithTimeout(m.ctx, audioCallBudget)
	callReq := request
	callReq.Model = ref.Model
	stream, err := callAudioProvider(callCtx, provider.Audio, callReq)
	if err != nil {
		failure := g.failure(ref, err)
		var acceptedErr *acceptedAudioError
		if errors.As(err, &acceptedErr) {
			resolved := acceptedErr.model
			if resolved == "" {
				resolved = ref.Model
			}
			if imageUSD.MatchString(acceptedErr.usage.Cost) {
				status := OutcomeError
				if failure.Kind == KindCanceled {
					status = OutcomeCanceled
				}
				m.finish(Outcome{
					Status: status, Cost: CostReported, ProviderRequestID: acceptedErr.requestID,
					ModelResolved: resolved, Usage: acceptedErr.usage, ErrorCode: string(failure.Kind),
				})
			} else {
				m.fail(failure, acceptedErr.requestID, resolved, true)
			}
			cancel()
			m.release()
			releaseOrMark(&Error{Kind: KindBadResponse})
			return nil, failure
		}
		m.fail(failure, "", ref.Model, false)
		cancel()
		m.release()
		releaseOrMark(failure)
		return nil, failure
	}
	if !IsSupportedOutputAudioContentType(stream.ContentType()) {
		badFormat := &Error{Kind: KindBadResponse, Provider: ref.Provider}
		u := stream.Usage()
		resolved := stream.Model()
		if resolved == "" {
			resolved = ref.Model
		}
		if imageUSD.MatchString(u.Cost) {
			m.finish(Outcome{
				Status: OutcomeError, Cost: CostReported, ProviderRequestID: stream.ProviderRequestID(),
				ModelResolved: resolved, Usage: u, ErrorCode: string(KindBadResponse),
			})
		} else {
			m.fail(badFormat, stream.ProviderRequestID(), resolved, true)
		}
		_ = stream.Close()
		cancel()
		m.release()
		releaseOrMark(badFormat)
		return nil, badFormat
	}
	lengthS := 0
	if request.Params.LengthS != nil {
		lengthS = *request.Params.LengthS
	}
	return &AudioSession{
		stream: stream, gateway: g, meter: m, ref: ref, owner: owner,
		idemKey: audioKey, token: claim.Token, kind: request.Kind,
		lengthS: lengthS, textLen: utf8.RuneCountInString(request.Text), cancel: cancel,
	}, nil
}
