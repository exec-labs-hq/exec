package openrouter

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"math"
	"strings"

	sdk "github.com/OpenRouterTeam/go-sdk"
	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/OpenRouterTeam/go-sdk/models/operations"
	"github.com/exec/api/internal/inference"
)

func (c *Client) Transcribe(ctx context.Context, request inference.TranscribeRequest) (inference.TranscribeResult, error) {
	ctx, meta := withMeta(ctx)
	call := components.STTRequest{
		Model: request.Model,
		InputAudio: components.STTInputAudio{
			Data:   base64.StdEncoding.EncodeToString(request.Audio),
			Format: strings.ToLower(strings.TrimSpace(request.Format)),
		},
		ResponseFormat:         components.STTRequestResponseFormatVerboseJSON.ToPointer(),
		TimestampGranularities: []components.STTTimestampGranularity{components.STTTimestampGranularityWord},
	}
	if lang := strings.TrimSpace(request.Language); lang != "" {
		call.Language = sdk.Pointer(lang)
	}
	resp, err := c.sdk.STT.CreateTranscription(ctx, call, operations.WithRetries(sendOnce))
	if err != nil {
		return inference.TranscribeResult{}, toError(err, meta)
	}
	if resp == nil {
		return inference.TranscribeResult{}, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	words := make([]inference.TranscribeWord, 0, len(resp.Words))
	for _, w := range resp.Words {
		words = append(words, inference.TranscribeWord{
			StartMS: int64(math.Round(w.Start * 1000)),
			EndMS:   int64(math.Round(w.End * 1000)),
			Text:    w.Word,
		})
	}
	result := inference.TranscribeResult{
		Model:    request.Model,
		Language: derefString(resp.Language),
		Words:    words,
	}
	if resp.Duration != nil && *resp.Duration >= 0 && !math.IsNaN(*resp.Duration) {
		result.DurationS = *resp.Duration
	}
	if usage := resp.Usage; usage != nil {
		result.Usage.Cost = money(usage.Cost)
		result.Usage.Raw, _ = json.Marshal(usage)
		if usage.Seconds != nil && *usage.Seconds > 0 && !math.IsNaN(*usage.Seconds) {
			result.Usage.Add(inference.MeterAudioSeconds, inference.UnitSeconds, int64(math.Ceil(*usage.Seconds)), "")
		}
		if usage.InputTokens != nil {
			result.Usage.Add(inference.MeterInputTokens, inference.UnitToken, *usage.InputTokens, "")
		}
		if usage.OutputTokens != nil {
			result.Usage.Add(inference.MeterOutputTokens, inference.UnitToken, *usage.OutputTokens, "")
		}
	}
	return result, nil
}
