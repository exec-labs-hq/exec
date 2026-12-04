// Package openrouter adapts the OpenRouter Go SDK to the inference interfaces.
//
// It is the only package that imports the SDK. SDK types never leave it: every
// request and response is converted at this boundary, and every SDK error is
// translated into one *inference.Error.
package openrouter

import (
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	sdk "github.com/OpenRouterTeam/go-sdk"
	"github.com/OpenRouterTeam/go-sdk/retry"
	"github.com/exec/api/internal/inference"
)

// Name is the provider name used in model references ("openrouter:...").
const Name = "openrouter"

// DefaultBaseURL is the OpenRouter origin. API paths are appended per call.
const DefaultBaseURL = "https://openrouter.ai"

const defaultCatalogTTL = 10 * time.Minute

// Paid calls (chat, streams, decisions) are never retried here. A POST that
// failed after the provider received it may still have run and been billed,
// and a resend would be a second charge behind one ledger entry. Their errors
// carry Retryable and Retry-After, so the caller decides, and each attempt it
// makes is its own metered call.
var sendOnce = retry.Config{Strategy: "none"}

// readRetry applies only to the idempotent catalog read. It replaces the SDK
// default, which backs off on 5xx for up to an hour, with roughly two seconds.
// 4xx, including 429, is never retried.
var readRetry = retry.Config{
	Strategy: "backoff",
	Backoff: &retry.BackoffStrategy{
		InitialInterval: 250, MaxInterval: 1000, Exponent: 2, MaxElapsedTime: 2000,
	},
	RetryConnectionErrors: true,
}

// Config configures the adapter.
type Config struct {
	APIKey string
	// BaseURL is the OpenRouter origin; empty means DefaultBaseURL.
	BaseURL string
	// AppURL and AppTitle attribute traffic to Exec on OpenRouter. Optional.
	AppURL, AppTitle string
	// HTTPClient carries every call. It must not set a response header
	// timeout shorter than a slow model's first byte; deadlines come from ctx.
	HTTPClient *http.Client
	// CatalogTTL is how long the model list is cached; zero means ten minutes.
	CatalogTTL time.Duration

	// retry overrides readRetry. Tests only.
	retry *retry.Config
}

// Client implements inference.Chatter, inference.Decider, inference.Catalog,
// inference.ImageGenerator, inference.ImageCatalog, inference.AudioGenerator,
// inference.Transcriber, inference.PCMTranscriber, and inference.MediaCatalog.
type Client struct {
	sdk        *sdk.OpenRouter
	rawHTTP    httpDoer
	apiKey     string
	baseURL    string
	readRetry  retry.Config
	catalog    *catalog
	images     *cachedCatalog[inference.ImageModel]
	music      *cachedCatalog[inference.MediaModel]
	sfx        *cachedCatalog[inference.MediaModel]
	voice      *cachedCatalog[inference.MediaModel]
	transcribe *cachedCatalog[inference.MediaModel]
}

type httpDoer interface {
	Do(*http.Request) (*http.Response, error)
}

var (
	_ inference.Chatter        = (*Client)(nil)
	_ inference.Decider        = (*Client)(nil)
	_ inference.Catalog        = (*Client)(nil)
	_ inference.AudioGenerator = (*Client)(nil)
	_ inference.Transcriber    = (*Client)(nil)
	_ inference.PCMTranscriber = (*Client)(nil)
	_ inference.MediaCatalog   = (*Client)(nil)
)

// New builds a Client. It performs no network I/O.
func New(config Config) (*Client, error) {
	if strings.TrimSpace(config.APIKey) == "" {
		return nil, errors.New("openrouter: API key is required")
	}
	base := strings.TrimRight(strings.TrimSpace(config.BaseURL), "/")
	if base == "" {
		base = DefaultBaseURL
	}
	parsed, err := url.Parse(base)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
		return nil, errors.New("openrouter: base URL must be an absolute http(s) URL")
	}
	httpClient := config.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{}
	}
	options := []sdk.SDKOption{
		sdk.WithSecurity(config.APIKey),
		sdk.WithServerURL(base + "/api/v1"),
		sdk.WithClient(metaDoer{next: boundedImageDoer{next: httpClient}, referer: config.AppURL, title: config.AppTitle}),
		sdk.WithRetryConfig(sendOnce),
	}
	reads := readRetry
	if config.retry != nil {
		reads = *config.retry
	}
	ttl := config.CatalogTTL
	if ttl <= 0 {
		ttl = defaultCatalogTTL
	}
	rawHTTP := metaDoer{next: httpClient, referer: config.AppURL, title: config.AppTitle}
	client := &Client{sdk: sdk.New(options...), rawHTTP: rawHTTP, apiKey: config.APIKey, baseURL: base, readRetry: reads}
	client.catalog = newCatalog(client.fetchModels, ttl)
	client.images = newCachedCatalog(client.fetchImageModels, ttl)
	client.music = newCachedCatalog(client.fetchMusicModels, ttl)
	client.sfx = newCachedCatalog(client.fetchSFXModels, ttl)
	client.voice = newCachedCatalog(client.fetchVoiceModels, ttl)
	client.transcribe = newCachedCatalog(client.fetchTranscribeModels, ttl)
	return client, nil
}

// Provider describes what this adapter offers, for the inference registry.
func (c *Client) Provider() inference.Provider {
	return inference.Provider{
		Name: Name, Chat: c, Decide: c, Catalog: c,
		Images: c, ImageCatalog: c,
		Audio: c, Transcribe: c, Dictation: c, MediaCatalog: c,
	}
}
