// Package inference owns the Exec-to-Bifrost inference boundary.
package inference

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// CompletionRequest is provider-neutral at the Exec boundary. Message content is
// kept as JSON because it may be a string or structured tool blocks.
type CompletionRequest struct {
	Provider       string     `json:"provider"`
	Model          string     `json:"model"`
	System         string     `json:"system"`
	Messages       []Message  `json:"messages"`
	Tools          []Tool     `json:"tools"`
	MaxTokens      int        `json:"max_tokens,omitempty"`
	Thinking       bool       `json:"thinking,omitempty"`
	ThinkingBudget int        `json:"thinking_budget,omitempty"`
	ThreadID       *uuid.UUID `json:"thread_id,omitempty"`
}

type Message struct {
	Role    string          `json:"role"`
	Content json.RawMessage `json:"content"`
}

type Tool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"input_schema"`
}

type CompletionEvent struct {
	Kind             string         `json:"kind"`
	Text             string         `json:"text,omitempty"`
	ID               string         `json:"id,omitempty"`
	Name             string         `json:"name,omitempty"`
	Args             map[string]any `json:"args,omitempty"`
	InputTokens      int64          `json:"inputTokens,omitempty"`
	OutputTokens     int64          `json:"outputTokens,omitempty"`
	ReasoningTokens  int64          `json:"reasoningTokens,omitempty"`
	CacheReadTokens  int64          `json:"cacheReadTokens,omitempty"`
	CacheWriteTokens int64          `json:"cacheWriteTokens,omitempty"`
}

// UsageRecord contains identifiers and metrics only. It intentionally has no
// prompt, transcript, response, tool, or audio payload fields.
type UsageRecord struct {
	ID, UserID, SessionID uuid.UUID
	ThreadID              *uuid.UUID
	RequestID             string
	BifrostRequestID      string
	Capability            string
	Path                  string
	Provider              string
	ModelRequested        string
	ModelResolved         string
	Status                string
	ErrorCode             string
	CostSource            string
	CostAccuracy          string
	CostStatus            string
	PricingProfile        string
	PricingVersion        string
	PricingEffectiveAt    *time.Time
	BillingUnit           string
	BillableQuantity      string
	UnitRateUSD           string
	PricingFeatures       map[string]any
	InputCostUSD          string
	OutputCostUSD         string
	ReasoningCostUSD      string
	TotalCostUSD          string
	InputTokens           int64
	OutputTokens          int64
	ReasoningTokens       int64
	CachedReadTokens      int64
	CachedWriteTokens     int64
	TotalTokens           int64
	AudioInputMS          int64
	AudioOutputMS         int64
	ProcessedAudioSeconds string
	BillableAudioSeconds  string
	AudioChannels         int
	Characters            int64
	ProviderCredits       string
	OpenMS                int64
	FirstByteMS           int64
	TotalMS               int64
	ProviderMS            int64
	BytesIn               int64
	BytesOut              int64
	EventCount            int64
	CreatedAt             time.Time
}

type Recorder interface {
	Record(UsageRecord)
}

type NoopRecorder struct{}

func (NoopRecorder) Record(UsageRecord) {}
