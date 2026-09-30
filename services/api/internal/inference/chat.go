package inference

import (
	"context"
	"strings"
)

// Chatter generates assistant messages. Chat returns the whole response;
// ChatStream returns it incrementally.
type Chatter interface {
	Chat(ctx context.Context, request ChatRequest) (ChatResponse, error)
	ChatStream(ctx context.Context, request ChatRequest) (ChatStream, error)
}

// ChatStream yields chunks until Recv returns io.EOF. Any other error ends the
// stream. Close must always be called and is safe to call more than once.
type ChatStream interface {
	Recv() (ChatChunk, error)
	Close() error
}

// Role is the author of a chat message.
type Role string

const (
	RoleSystem    Role = "system"
	RoleUser      Role = "user"
	RoleAssistant Role = "assistant"
)

// Response format types.
const (
	FormatText       = "text"
	FormatJSONObject = "json_object"
	FormatJSONSchema = "json_schema"
)

// Bounds on one chat request. Body size is bounded separately by the HTTP layer.
const (
	MaxMessages  = 256
	MaxFallbacks = 3
	maxStops     = 4
	maxOutput    = 200_000
)

// ChatRequest is a provider-neutral chat completion request. New provider
// features are added here as typed fields on purpose, never as a free-form map.
type ChatRequest struct {
	// Model is an alias or a model reference; see Policy.Resolve.
	Model string `json:"model"`
	// Fallbacks are tried in order if Model fails. Same provider only.
	Fallbacks      []string        `json:"fallbacks,omitempty"`
	Messages       []Message       `json:"messages"`
	MaxTokens      *int64          `json:"max_tokens,omitempty"`
	Temperature    *float64        `json:"temperature,omitempty"`
	TopP           *float64        `json:"top_p,omitempty"`
	Stop           []string        `json:"stop,omitempty"`
	ResponseFormat *ResponseFormat `json:"response_format,omitempty"`
}

// Message is one text chat turn.
type Message struct {
	Role    Role   `json:"role"`
	Content string `json:"content"`
}

// ResponseFormat constrains the assistant output.
type ResponseFormat struct {
	Type       string      `json:"type"`
	JSONSchema *JSONSchema `json:"json_schema,omitempty"`
}

// JSONSchema is a named output schema for FormatJSONSchema.
type JSONSchema struct {
	Name   string         `json:"name"`
	Schema map[string]any `json:"schema"`
	Strict bool           `json:"strict,omitempty"`
}

// ChatResponse is a complete assistant turn.
type ChatResponse struct {
	ID           string  `json:"id"`
	Model        string  `json:"model"`
	Message      Message `json:"message"`
	FinishReason string  `json:"finish_reason,omitempty"`
	Usage        Usage   `json:"usage"`
}

// ChatChunk is one streamed increment. Usage is set only on the final chunk.
type ChatChunk struct {
	ID           string `json:"id,omitempty"`
	Model        string `json:"model,omitempty"`
	Delta        string `json:"delta,omitempty"`
	FinishReason string `json:"finish_reason,omitempty"`
	Usage        *Usage `json:"usage,omitempty"`
}

// Validate checks the request shape before any provider is paid to reject it.
func (r ChatRequest) Validate() error {
	if len(r.Messages) == 0 {
		return invalid("at least one message is required")
	}
	if len(r.Messages) > MaxMessages {
		return invalid("at most %d messages are allowed", MaxMessages)
	}
	for i, message := range r.Messages {
		switch message.Role {
		case RoleSystem, RoleUser, RoleAssistant:
		default:
			return invalid("messages[%d].role must be system, user, or assistant", i)
		}
		if strings.TrimSpace(message.Content) == "" {
			return invalid("messages[%d].content is required", i)
		}
	}
	if len(r.Fallbacks) > MaxFallbacks {
		return invalid("at most %d fallbacks are allowed", MaxFallbacks)
	}
	if r.MaxTokens != nil && (*r.MaxTokens < 1 || *r.MaxTokens > maxOutput) {
		return invalid("max_tokens must be between 1 and %d", maxOutput)
	}
	if r.Temperature != nil && (*r.Temperature < 0 || *r.Temperature > 2) {
		return invalid("temperature must be between 0 and 2")
	}
	if r.TopP != nil && (*r.TopP <= 0 || *r.TopP > 1) {
		return invalid("top_p must be greater than 0 and at most 1")
	}
	if len(r.Stop) > maxStops {
		return invalid("at most %d stop sequences are allowed", maxStops)
	}
	return r.ResponseFormat.validate()
}

func (f *ResponseFormat) validate() error {
	if f == nil {
		return nil
	}
	switch f.Type {
	case FormatText, FormatJSONObject:
		if f.JSONSchema != nil {
			return invalid("response_format.json_schema is only valid with type json_schema")
		}
	case FormatJSONSchema:
		if f.JSONSchema == nil || strings.TrimSpace(f.JSONSchema.Name) == "" || len(f.JSONSchema.Schema) == 0 {
			return invalid("response_format.json_schema needs a name and a schema")
		}
	default:
		return invalid("response_format.type must be text, json_object, or json_schema")
	}
	return nil
}
