package ossruntime

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"unicode"

	"github.com/google/uuid"
)

const maxAPIKeyLength = 512

var (
	// ErrInvalidAPIKey indicates an API key failed length or control-character validation.
	ErrInvalidAPIKey         = errors.New("invalid api key")
	errRuntimeStopped        = errors.New("oss runtime is shutting down")
	errProvidersPrecondition = errors.New("provider configuration precondition failed")
)

type providersSnapshot struct {
	status ProvidersStatus
	etag   string
}

func (r *Runtime) providersSnapshot() providersSnapshot {
	r.mu.Lock()
	defer r.mu.Unlock()
	return providersSnapshot{r.Status(), r.providersETag}
}

// Update validates and atomically applies new Gemini and OpenRouter API keys.
// An empty key immediately disables that provider; a changed OpenRouter key drains the prior gateway.
func (r *Runtime) Update(rawGeminiKey, rawOpenRouterKey string) (ProvidersStatus, error) {
	snapshot, err := r.updateProviders(context.Background(), nil, rawGeminiKey, rawOpenRouterKey)
	return snapshot.status, err
}

func (r *Runtime) updateProviders(ctx context.Context, ifMatch *string, rawGeminiKey, rawOpenRouterKey string) (providersSnapshot, error) {
	geminiKey, err := normalizeAPIKey(rawGeminiKey)
	if err != nil {
		return providersSnapshot{}, err
	}
	openRouterKey, err := normalizeAPIKey(rawOpenRouterKey)
	if err != nil {
		return providersSnapshot{}, err
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return providersSnapshot{}, err
	}
	if r.stopped {
		return providersSnapshot{}, errRuntimeStopped
	}
	if ifMatch != nil && *ifMatch != r.providersETag {
		return providersSnapshot{}, errProvidersPrecondition
	}

	orChanged := openRouterKey != r.openRouterKey
	var nextOR *openRouterBundle
	var nextGem *geminiBundle
	// Unpublished bundles must be retired if building the other provider
	// fails or the client disconnects before this update commits.
	defer func() {
		if nextOR != nil {
			nextOR.gateway.Stop()
		}
		if nextGem != nil {
			nextGem.cancel()
		}
	}()
	if orChanged && openRouterKey != "" {
		nextOR, err = r.buildOpenRouter(openRouterKey)
		if err != nil {
			return providersSnapshot{}, err
		}
	}

	gemChanged := geminiKey != r.geminiKey
	if gemChanged && geminiKey != "" {
		nextGem, err = r.buildGemini(geminiKey)
		if err != nil {
			return providersSnapshot{}, err
		}
	}

	nextTag := strconv.Quote(uuid.NewString())
	if err := ctx.Err(); err != nil {
		return providersSnapshot{}, err
	}

	if orChanged {
		prev := r.openRouter.Swap(nextOR)
		nextOR = nil
		r.openRouterKey = openRouterKey
		if prev != nil && prev.gateway != nil {
			r.retireGatewayLocked(prev.gateway)
		}
	}
	if gemChanged {
		prev := r.gemini.Swap(nextGem)
		nextGem = nil
		r.geminiKey = geminiKey
		if prev != nil {
			prev.cancel()
		}
	}

	r.refreshDictationLocked()
	// An acknowledged no-op must fence older requests too. Only key changes
	// rebuild provider bundles or close live connections.
	r.providersETag = nextTag
	return providersSnapshot{r.Status(), r.providersETag}, nil
}

func normalizeAPIKey(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > maxAPIKeyLength {
		return "", ErrInvalidAPIKey
	}
	for _, ch := range trimmed {
		if unicode.IsControl(ch) {
			return "", ErrInvalidAPIKey
		}
	}
	return trimmed, nil
}
