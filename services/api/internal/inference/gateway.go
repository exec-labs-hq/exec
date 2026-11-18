package inference

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"time"
)

// GatewayConfig wires a Gateway. Registry, Policy, and Ledger are required.
type GatewayConfig struct {
	Registry *Registry
	Policy   Policy
	Ledger   Ledger
	// Idempotency records keyed decisions for replay; without it DecideOnce refuses.
	Idempotency IdempotencyStore
	// MediaBlobs stores generated image bytes outside the idempotency record; ReadOnlyMediaBlobs
	// replays stored manifests while recording new purchases inline during rollouts or rollbacks.
	MediaBlobs         MediaBlobStore
	ReadOnlyMediaBlobs bool
	// Limits bound each user's calls; the zero value is unlimited.
	Limits Limits
	Logger *slog.Logger
}

// Gateway is the single concurrent-safe entry point for inference across HTTP and in-process callers.
type Gateway struct {
	registry      *Registry
	policy        Policy
	ledger        Ledger
	idem          IdempotencyStore
	blobs         MediaBlobStore
	readOnlyBlobs bool
	limits        Limits
	logger        *slog.Logger
	now           func() time.Time
	// stopping is canceled by Stop; every call's context follows it.
	stopping context.Context
	stop     context.CancelFunc
}

// NewGateway validates the configuration so a broken policy fails at startup.
func NewGateway(config GatewayConfig) (*Gateway, error) {
	if config.Registry == nil {
		return nil, errors.New("inference: registry is required")
	}
	if config.Ledger == nil {
		return nil, errors.New("inference: usage ledger is required")
	}
	if err := config.Policy.validate(config.Registry); err != nil {
		return nil, errors.New("inference: " + err.Error())
	}
	logger := config.Logger
	if logger == nil {
		logger = slog.Default()
	}
	stopping, stop := context.WithCancel(context.Background())
	return &Gateway{
		registry: config.Registry, policy: config.Policy, ledger: config.Ledger, idem: config.Idempotency,
		blobs: config.MediaBlobs, readOnlyBlobs: config.ReadOnlyMediaBlobs, limits: config.Limits,
		logger: logger, now: time.Now, stopping: stopping, stop: stop,
	}, nil
}

// Stop cancels every call in flight and refuses new ones, for shutdown. Canceled calls still
// settle their ledger entry with unknown cost so a restart never leaves usage pending.
func (g *Gateway) Stop() { g.stop() }

// Aliases returns the alias table so clients can offer stable model names.
func (g *Gateway) Aliases() map[string]string { return g.policy.AliasTargets() }

// Chat runs one complete chat call, metered in the ledger.
func (g *Gateway) Chat(ctx context.Context, owner Owner, request ChatRequest) (ChatResponse, error) {
	call, ref, provider, err := g.prepareChat(owner, request)
	if err != nil {
		return ChatResponse{}, err
	}
	return metered(g, ctx, owner, OperationCompletion, ref, request.Model,
		func(ctx context.Context) (ChatResponse, error) { return provider.Chat.Chat(ctx, call) },
		func(r ChatResponse) (string, string, Usage) { return r.ID, r.Model, r.Usage })
}

// Decide runs one decision call, metered in the ledger.
func (g *Gateway) Decide(ctx context.Context, owner Owner, request DecisionRequest) (DecisionResponse, error) {
	ref, provider, err := g.prepareDecision(owner, request)
	if err != nil {
		return DecisionResponse{}, err
	}
	return g.decide(ctx, owner, request, ref, provider)
}

func (g *Gateway) prepareDecision(owner Owner, request DecisionRequest) (ModelRef, Provider, error) {
	if err := owner.validate(); err != nil {
		return ModelRef{}, Provider{}, err
	}
	if err := request.Validate(); err != nil {
		return ModelRef{}, Provider{}, err
	}
	return g.route(request.Model, func(p Provider) bool { return p.Decide != nil })
}

func (g *Gateway) decide(ctx context.Context, owner Owner, request DecisionRequest, ref ModelRef, provider Provider) (DecisionResponse, error) {
	call := request
	call.Model = ref.Model
	return metered(g, ctx, owner, OperationDecision, ref, request.Model,
		func(ctx context.Context) (DecisionResponse, error) { return provider.Decide.Decide(ctx, call) },
		func(r DecisionResponse) (string, string, Usage) { return r.ID, r.Model, r.Usage })
}

// DecideOnce runs a decision at most once per (user, key). The first attempt
// buys it and records the answer durably; a retry with the same key and request
// returns that answer, and replayed is true. The provider is not called again.
//
// Once it holds the claim the call no longer follows the caller's context. If
// the caller gives up mid-call (its deadline, a dropped connection) the call
// still finishes and its answer is recorded, so the retry finds it instead of
// buying a second decision. The call is bounded by idempotentDecisionBudget
// and stops when the Gateway does.
//
// A call refused before the provider did any work releases the key, so a retry
// buys: nothing was bought. A call that may have been bought (a timeout, a lost
// connection, an unusable answer, a provider 5xx, or a server that died before
// recording the answer) keeps the key as outcome-unknown, and a retry gets
// KindIdempotencyOutcomeUnknown instead of a second purchase. The caller must
// decide whether to spend again, for example with a new key.
func (g *Gateway) DecideOnce(ctx context.Context, owner Owner, key string, request DecisionRequest) (response DecisionResponse, replayed bool, err error) {
	if g.idem == nil {
		return DecisionResponse{}, false, &Error{Kind: KindInternal, Err: errors.New("idempotency store is not configured")}
	}
	if !validIdempotencyKey(key) {
		return DecisionResponse{}, false, invalid("idempotency key must be %d-%d letters, digits, '_', '-', '.' or ':'",
			minIdempotencyKey, maxIdempotencyKey)
	}
	ref, provider, err := g.prepareDecision(owner, request)
	if err != nil {
		return DecisionResponse{}, false, err
	}
	digest, err := request.digest()
	if err != nil {
		return DecisionResponse{}, false, &Error{Kind: KindInternal, Err: err}
	}
	claim, err := g.idem.Claim(ctx, owner, key, digest)
	if err != nil {
		// Without the record a retry could buy twice, so the call is refused.
		g.logger.ErrorContext(ctx, "keyed decision refused: idempotency store unavailable",
			"user_id", owner.UserID, "error", err)
		return DecisionResponse{}, false, &Error{Kind: KindMeteringUnavailable, Err: err}
	}
	switch claim.State {
	case ClaimAcquired:
	case ClaimReplay:
		if err := json.Unmarshal(claim.Response, &response); err != nil {
			return DecisionResponse{}, false, &Error{Kind: KindInternal, Err: err}
		}
		return response, true, nil
	case ClaimInProgress:
		return DecisionResponse{}, false, &Error{Kind: KindIdempotencyInProgress, RetryAfter: inProgressRetryAfter}
	case ClaimMismatch:
		return DecisionResponse{}, false, &Error{Kind: KindIdempotencyMismatch}
	case ClaimOutcomeUnknown:
		return DecisionResponse{}, false, &Error{Kind: KindIdempotencyOutcomeUnknown}
	default:
		return DecisionResponse{}, false, &Error{Kind: KindInternal, Err: errors.New("unknown idempotency claim state")}
	}
	callCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), idempotentDecisionBudget)
	defer cancel()
	response, err = g.decide(callCtx, owner, request, ref, provider)
	g.settleClaim(callCtx, owner, key, claim.Token, response, err)
	if err != nil {
		return DecisionResponse{}, false, err
	}
	return response, false, nil
}

// settleClaim records a paid answer. After a failure it releases the key only
// when the call was provably never bought, and otherwise keeps it as
// outcome-unknown. It detaches from the call's deadline so a slow call cannot
// strand the claim.
func (g *Gateway) settleClaim(ctx context.Context, owner Owner, key, token string, response any, callErr error) {
	ctx = context.WithoutCancel(ctx)
	if callErr != nil {
		if AsError(callErr).Kind.provablyNotPurchased() {
			g.retrySettle(ctx, "release", owner, key, func(ctx context.Context) error {
				return g.idem.Release(ctx, owner, key, token)
			})
			return
		}
		g.retrySettle(ctx, "mark unknown", owner, key, func(ctx context.Context) error {
			return g.idem.MarkUnknown(ctx, owner, key, token)
		})
		return
	}
	encoded, err := json.Marshal(response)
	if err != nil {
		g.logger.ErrorContext(ctx, "paid decision not recorded for replay", "user_id", owner.UserID, "error", err)
		return
	}
	g.retrySettle(ctx, "complete", owner, key, func(ctx context.Context) error {
		return g.idem.Complete(ctx, owner, key, token, encoded)
	})
}

func (g *Gateway) retrySettle(ctx context.Context, action string, owner Owner, key string, attempt func(context.Context) error) {
	var err error
	for i := 0; i < settleAttempts; i++ {
		attemptCtx, cancel := context.WithTimeout(ctx, settleTimeout)
		err = attempt(attemptCtx)
		cancel()
		if err == nil {
			return
		}
		if i+1 < settleAttempts {
			time.Sleep(settleRetryDelay)
		}
	}
	// The claim stays pending; after IdempotencyLease it reads as outcome-unknown.
	g.logger.ErrorContext(ctx, "idempotency claim left pending",
		"action", action, "user_id", owner.UserID, "error", err)
}

// metered runs one request-response provider call under a ledger entry: begin,
// call inside the metered lifetime, then settle. report extracts the provider
// request ID, the model the provider says it ran, and the usage.
func metered[T any](g *Gateway, ctx context.Context, owner Owner, operation Operation, ref ModelRef, requested string,
	call func(context.Context) (T, error), report func(T) (string, string, Usage)) (T, error) {
	var zero T
	meter, err := g.begin(ctx, owner, operation, ref, requested)
	if err != nil {
		return zero, err
	}
	defer meter.release()
	response, err := call(meter.ctx)
	if err != nil {
		failure := g.failure(ref, err)
		meter.fail(failure, "", "", false)
		return zero, failure
	}
	id, model, usage := report(response)
	meter.succeed(id, model, usage)
	return response, nil
}

// prepareChat validates a chat request and rewrites it for its provider.
func (g *Gateway) prepareChat(owner Owner, request ChatRequest) (ChatRequest, ModelRef, Provider, error) {
	if err := owner.validate(); err != nil {
		return ChatRequest{}, ModelRef{}, Provider{}, err
	}
	if err := request.Validate(); err != nil {
		return ChatRequest{}, ModelRef{}, Provider{}, err
	}
	ref, provider, err := g.route(request.Model, func(p Provider) bool { return p.Chat != nil })
	if err != nil {
		return ChatRequest{}, ModelRef{}, Provider{}, err
	}
	call := request
	call.Model = ref.Model
	call.MaxTokens = g.policy.outputTokens(request.MaxTokens)
	call.Fallbacks = make([]string, 0, len(request.Fallbacks))
	for _, fallback := range request.Fallbacks {
		fallbackRef, err := g.policy.Resolve(fallback)
		if err != nil {
			return ChatRequest{}, ModelRef{}, Provider{}, err
		}
		// Cross-provider fallback would need the Gateway to retry on another
		// adapter; providers only fall back within their own catalog.
		if fallbackRef.Provider != ref.Provider {
			return ChatRequest{}, ModelRef{}, Provider{}, invalid("fallbacks must use the same provider as model")
		}
		call.Fallbacks = append(call.Fallbacks, fallbackRef.Model)
	}
	return call, ref, provider, nil
}

// route resolves a model and finds the provider that will serve it.
func (g *Gateway) route(requested string, supports func(Provider) bool) (ModelRef, Provider, error) {
	ref, err := g.policy.Resolve(requested)
	if err != nil {
		return ModelRef{}, Provider{}, err
	}
	provider, ok := g.registry.Lookup(ref.Provider)
	if !ok {
		return ModelRef{}, Provider{}, &Error{Kind: KindModelNotAllowed, Detail: "that model is not available on this server"}
	}
	if !supports(provider) {
		return ModelRef{}, Provider{}, &Error{Kind: KindNotSupported, Provider: ref.Provider,
			Detail: "that model's provider does not support this operation"}
	}
	return ref, provider, nil
}

// failure normalizes an adapter error and stamps the provider on it.
func (g *Gateway) failure(ref ModelRef, err error) *Error {
	typed := AsError(err)
	if typed.Provider == "" {
		typed.Provider = ref.Provider
	}
	return typed
}
