package openrouter

import (
	"context"
	"encoding/json"
	"strings"

	sdk "github.com/OpenRouterTeam/go-sdk"
	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/OpenRouterTeam/go-sdk/models/operations"
	"github.com/OpenRouterTeam/go-sdk/optionalnullable"
	"github.com/exec/api/internal/inference"
)

// Chat calls POST /api/v1/chat/completions without streaming.
func (c *Client) Chat(ctx context.Context, request inference.ChatRequest) (inference.ChatResponse, error) {
	ctx, meta := withMeta(ctx)
	response, err := c.sdk.Chat.Send(ctx, chatRequest(request, false), nil)
	if err != nil {
		return inference.ChatResponse{}, toError(err, meta)
	}
	if response == nil || response.ChatResult == nil || len(response.ChatResult.Choices) == 0 {
		return inference.ChatResponse{}, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	result := response.ChatResult
	choice := result.Choices[0]
	out := inference.ChatResponse{
		ID:      result.ID,
		Model:   result.Model,
		Message: inference.Message{Role: inference.RoleAssistant, Content: assistantText(choice.Message)},
	}
	if choice.FinishReason != nil {
		out.FinishReason = string(*choice.FinishReason)
	}
	if result.Usage != nil {
		out.Usage = chatUsage(result.Usage)
	}
	return out, nil
}

// ChatStream calls POST /api/v1/chat/completions with server-sent events.
func (c *Client) ChatStream(ctx context.Context, request inference.ChatRequest) (inference.ChatStream, error) {
	ctx, meta := withMeta(ctx)
	response, err := c.sdk.Chat.Send(ctx, chatRequest(request, true), nil,
		operations.WithAcceptHeaderOverride(operations.AcceptHeaderEnumTextEventStream))
	if err != nil {
		return nil, toError(err, meta)
	}
	if response == nil || response.EventStream == nil {
		return nil, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	return &chatStream{ctx: ctx, events: response.EventStream}, nil
}

func chatRequest(request inference.ChatRequest, stream bool) components.ChatRequest {
	body := components.ChatRequest{
		Model:       sdk.Pointer(request.Model),
		Messages:    chatMessages(request.Messages),
		Stream:      sdk.Pointer(stream),
		MaxTokens:   optional(request.MaxTokens),
		Temperature: optional(request.Temperature),
		TopP:        optional(request.TopP),
	}
	if len(request.Fallbacks) > 0 {
		// OpenRouter tries "models" in order; the primary model leads the list.
		body.Models = append([]string{request.Model}, request.Fallbacks...)
	}
	if len(request.Stop) > 0 {
		body.Stop = optionalnullable.From(sdk.Pointer(components.CreateStopArrayOfStr(request.Stop)))
	}
	if format := request.ResponseFormat; format != nil {
		body.ResponseFormat = responseFormat(*format)
	}
	return body
}

func chatMessages(messages []inference.Message) []components.ChatMessages {
	out := make([]components.ChatMessages, 0, len(messages))
	for _, message := range messages {
		switch message.Role {
		case inference.RoleSystem:
			out = append(out, components.CreateChatMessagesSystem(components.ChatSystemMessage{
				Role: components.ChatSystemMessageRoleSystem, Content: components.CreateChatSystemMessageContentStr(message.Content),
			}))
		case inference.RoleAssistant:
			content := components.CreateChatAssistantMessageContentStr(message.Content)
			out = append(out, components.CreateChatMessagesAssistant(components.ChatAssistantMessage{
				Role: components.ChatAssistantMessageRoleAssistant, Content: optionalnullable.From(&content),
			}))
		default:
			out = append(out, components.CreateChatMessagesUser(components.ChatUserMessage{
				Role: components.ChatUserMessageRoleUser, Content: components.CreateChatUserMessageContentStr(message.Content),
			}))
		}
	}
	return out
}

func responseFormat(format inference.ResponseFormat) *components.ResponseFormat {
	var out components.ResponseFormat
	switch format.Type {
	case inference.FormatJSONObject:
		out = components.CreateResponseFormatJSONObject(components.ChatFormatJSONObjectConfig{
			Type: components.ChatFormatJSONObjectConfigTypeJSONObject,
		})
	case inference.FormatJSONSchema:
		schema := components.ChatJSONSchemaConfig{Name: format.JSONSchema.Name, Schema: format.JSONSchema.Schema}
		if format.JSONSchema.Strict {
			schema.Strict = optionalnullable.From(sdk.Pointer(true))
		}
		out = components.CreateResponseFormatJSONSchema(components.ChatFormatJSONSchemaConfig{
			Type: components.ChatFormatJSONSchemaConfigTypeJSONSchema, JSONSchema: schema,
		})
	default:
		out = components.CreateResponseFormatText(components.ChatFormatTextConfig{Type: components.ChatFormatTextConfigTypeText})
	}
	return &out
}

// optional leaves a field unset when absent. optionalnullable.From(nil) would
// instead send an explicit JSON null, which some upstream models reject.
func optional[T any](value *T) optionalnullable.OptionalNullable[T] {
	if value == nil {
		return nil
	}
	return optionalnullable.From(value)
}

// assistantText flattens string or text-part content into one string.
func assistantText(message components.ChatAssistantMessage) string {
	content, ok := message.Content.Get()
	if !ok || content == nil {
		return ""
	}
	if content.Str != nil {
		return *content.Str
	}
	var b strings.Builder
	for _, item := range content.ArrayOfChatContentItems {
		if item.ChatContentText != nil {
			b.WriteString(item.ChatContentText.Text)
		}
	}
	return b.String()
}

// chatUsage converts OpenRouter's usage report into meters. The prompt and
// completion costs are attached to their meters only when OpenRouter billed
// the inference itself: with a BYOK key the charge is OpenRouter's fee, so the
// upstream split is left to the raw report rather than mislabelled.
func chatUsage(usage *components.ChatUsage) inference.Usage {
	out := inference.Usage{Raw: rawUsage(usage)}
	if cost, ok := usage.Cost.Get(); ok {
		out.Cost = money(cost)
	}
	var inputCost, outputCost string
	if details, ok := usage.CostDetails.Get(); ok && details != nil && (usage.IsBYOK == nil || !*usage.IsBYOK) {
		inputCost = money(&details.UpstreamInferencePromptCost)
		outputCost = money(&details.UpstreamInferenceCompletionsCost)
	}
	out.Add(inference.MeterInputTokens, inference.UnitToken, usage.PromptTokens, inputCost)
	out.Add(inference.MeterOutputTokens, inference.UnitToken, usage.CompletionTokens, outputCost)
	if details, ok := usage.PromptTokensDetails.Get(); ok && details != nil {
		out.Add(inference.MeterCachedReadTokens, inference.UnitToken, value(details.CachedTokens), "")
		out.Add(inference.MeterCachedWriteTokens, inference.UnitToken, value(details.CacheWriteTokens), "")
		out.Add(inference.MeterInputAudioTokens, inference.UnitToken, value(details.AudioTokens), "")
	}
	if details, ok := usage.CompletionTokensDetails.Get(); ok && details != nil {
		out.Add(inference.MeterReasoningTokens, inference.UnitToken, optionalValue(details.ReasoningTokens), "")
		out.Add(inference.MeterOutputAudioTokens, inference.UnitToken, optionalValue(details.AudioTokens), "")
	}
	return out
}

func value(pointer *int64) int64 {
	if pointer == nil {
		return 0
	}
	return *pointer
}

func optionalValue(field optionalnullable.OptionalNullable[int64]) int64 {
	pointer, _ := field.Get()
	return value(pointer)
}

// rawUsage keeps the provider's usage object verbatim for the ledger. A value
// that cannot be encoded is dropped rather than failing a paid call.
func rawUsage(usage any) json.RawMessage {
	raw, err := json.Marshal(usage)
	if err != nil {
		return nil
	}
	return raw
}
