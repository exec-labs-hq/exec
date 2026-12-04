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
	resp, err := c.requestTranscription(ctx, request, components.STTRequestResponseFormatVerboseJSON,
		[]components.STTTimestampGranularity{components.STTTimestampGranularityWord})
	if err != nil {
		return inference.TranscribeResult{}, err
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
		Usage:    transcriptionUsage(resp.Usage),
	}
	if resp.Duration != nil && *resp.Duration >= 0 && !math.IsNaN(*resp.Duration) {
		result.DurationS = *resp.Duration
	}
	return result, nil
}

// TranscribePCM submits one 24 kHz mono PCM16 take as a WAV and returns the
// final text. Dictation does not need Studio's timestamped caption response.
func (c *Client) TranscribePCM(ctx context.Context, model string, pcm []byte, language string) (string, inference.Usage, error) {
	if len(pcm) == 0 || len(pcm)%2 != 0 || len(pcm) > inference.MaxTranscribeAudioBytes-wavHeaderBytes {
		return "", inference.Usage{}, &inference.Error{Kind: inference.KindInvalidRequest, Provider: Name}
	}
	header := wavHeader(len(pcm), inference.DictationSampleRate, 1)
	request := inference.TranscribeRequest{
		Model:    model,
		Language: transcriptionLanguage(language),
		Format:   "wav",
		Audio:    append(header[:], pcm...),
	}
	if err := request.Validate(); err != nil {
		return "", inference.Usage{}, err
	}
	resp, err := c.requestTranscription(ctx, request, components.STTRequestResponseFormatJSON, nil)
	if err != nil {
		return "", inference.Usage{}, err
	}
	return resp.Text, transcriptionUsage(resp.Usage), nil
}

// OpenRouter's optional hint uses ISO 639-1. Retain a BCP-47 tag's base
// language when it has a two-letter code, otherwise let the model detect it.
func transcriptionLanguage(tag string) string {
	base, _, _ := strings.Cut(tag, "-")
	if len(base) == 2 {
		return strings.ToLower(base)
	}
	return ""
}

func (c *Client) requestTranscription(
	ctx context.Context,
	request inference.TranscribeRequest,
	format components.STTRequestResponseFormat,
	timestamps []components.STTTimestampGranularity,
) (*components.STTResponse, error) {
	ctx, meta := withMeta(ctx)
	call := components.STTRequest{
		Model: request.Model,
		InputAudio: components.STTInputAudio{
			Data:   base64.StdEncoding.EncodeToString(request.Audio),
			Format: strings.ToLower(strings.TrimSpace(request.Format)),
		},
		ResponseFormat:         format.ToPointer(),
		TimestampGranularities: timestamps,
	}
	if lang := strings.TrimSpace(request.Language); lang != "" {
		call.Language = sdk.Pointer(lang)
	}
	resp, err := c.sdk.STT.CreateTranscription(ctx, call, operations.WithRetries(sendOnce))
	if err != nil {
		return nil, toError(err, meta)
	}
	if resp == nil {
		return nil, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	return resp, nil
}

func transcriptionUsage(usage *components.STTUsage) inference.Usage {
	var result inference.Usage
	if usage == nil {
		return result
	}
	result.Cost = money(usage.Cost)
	result.Raw, _ = json.Marshal(usage)
	if usage.Seconds != nil && *usage.Seconds > 0 && !math.IsNaN(*usage.Seconds) {
		result.Add(inference.MeterAudioSeconds, inference.UnitSeconds, int64(math.Ceil(*usage.Seconds)), "")
	}
	if usage.InputTokens != nil && *usage.InputTokens > 0 {
		result.Add(inference.MeterInputTokens, inference.UnitToken, *usage.InputTokens, "")
	}
	if usage.OutputTokens != nil && *usage.OutputTokens > 0 {
		result.Add(inference.MeterOutputTokens, inference.UnitToken, *usage.OutputTokens, "")
	}
	return result
}
