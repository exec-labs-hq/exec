package openrouter

import (
	"context"
	"math/big"
	"regexp"
	"slices"
	"strings"

	sdk "github.com/OpenRouterTeam/go-sdk"
	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/OpenRouterTeam/go-sdk/models/operations"
	"github.com/exec/api/internal/inference"
)

var (
	// Matches OpenRouter's explicit flat song/clip pricing statement in Lyria model descriptions
	// when pricing.request is omitted. Never invents or hardcodes a price.
	descriptionFlatPrice = regexp.MustCompile(`(?i)priced at \$([0-9]{1,6}(?:\.[0-9]{1,8})?)\s+per\s+(song|clip|request)\b`)

	curatedTranscribeModels = []string{
		"openai/whisper-large-v3",
		"elevenlabs/scribe-v2",
	}
)

func (c *Client) MediaModels(ctx context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
	switch kind {
	case inference.MediaKindMusic:
		return c.music.get(ctx)
	case inference.MediaKindSFX:
		return c.sfx.get(ctx)
	case inference.MediaKindVoice:
		return c.voice.get(ctx)
	case inference.MediaKindTranscribe:
		return c.transcribe.get(ctx)
	default:
		return nil, &inference.Error{Kind: inference.KindInvalidRequest, Provider: Name, Detail: "unsupported media kind"}
	}
}

func (c *Client) listModelsByModality(ctx context.Context, modality string) ([]components.Model, error) {
	ctx, meta := withMeta(ctx)
	req := &operations.GetModelsRequest{
		Limit:            sdk.Pointer(int64(catalogPageSize)),
		OutputModalities: sdk.Pointer(modality),
	}
	page, err := c.sdk.Models.List(ctx, req, operations.WithRetries(c.readRetry))
	var models []components.Model
	for pages := 0; err == nil && page != nil && pages < catalogMaxPages; pages++ {
		models = append(models, page.Result.Data...)
		if page.Next == nil {
			break
		}
		page, err = page.Next()
	}
	if err != nil {
		return nil, toError(err, meta)
	}
	return models, nil
}

func (c *Client) fetchMusicModels(ctx context.Context) ([]inference.MediaModel, error) {
	listed, err := c.listModelsByModality(ctx, "audio")
	if err != nil {
		return nil, err
	}
	out := make([]inference.MediaModel, 0, len(listed))
	for _, m := range listed {
		if !strings.HasPrefix(m.ID, "google/lyria-") {
			continue
		}
		out = append(out, normalizeMusicModel(m, inference.MediaKindMusic, false))
	}
	return out, nil
}

func (c *Client) fetchSFXModels(ctx context.Context) ([]inference.MediaModel, error) {
	music, err := c.music.get(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]inference.MediaModel, len(music))
	for i, m := range music {
		m.Kind = inference.MediaKindSFX
		m.Experimental = true
		out[i] = m
	}
	return out, nil
}

func (c *Client) fetchVoiceModels(ctx context.Context) ([]inference.MediaModel, error) {
	listed, err := c.listModelsByModality(ctx, "speech")
	if err != nil {
		return nil, err
	}
	out := make([]inference.MediaModel, 0, len(listed))
	for _, m := range listed {
		out = append(out, normalizeVoiceModel(m))
	}
	return out, nil
}

func (c *Client) fetchTranscribeModels(ctx context.Context) ([]inference.MediaModel, error) {
	listed, err := c.listModelsByModality(ctx, "transcription")
	if err != nil {
		return nil, err
	}
	out := make([]inference.MediaModel, 0, len(curatedTranscribeModels))
	for _, m := range listed {
		if !slices.Contains(curatedTranscribeModels, m.ID) {
			continue
		}
		out = append(out, normalizeTranscribeModel(m))
	}
	return out, nil
}

func normalizeMusicModel(m components.Model, kind inference.MediaKind, experimental bool) inference.MediaModel {
	name, maker := splitModelName(m.ID, m.Name)
	minLen, maxLen, defLen := 5.0, 180.0, "60"
	if strings.Contains(m.ID, "-clip") {
		minLen, maxLen, defLen = 30.0, 30.0, "30"
	}
	return inference.MediaModel{
		Ref:          m.ID,
		Name:         name,
		Maker:        maker,
		Blurb:        derefString(m.Description),
		Kind:         kind,
		Experimental: experimental,
		Params: map[string]inference.MediaParameter{
			"length_s":     {Type: "range", Min: &minLen, Max: &maxLen, Default: defLen},
			"instrumental": {Type: "boolean", Default: "true"},
		},
		Price: resolveMusicPrice(m),
	}
}

func normalizeVoiceModel(m components.Model) inference.MediaModel {
	name, maker := splitModelName(m.ID, m.Name)
	minSpeed, maxSpeed := 0.5, 2.0
	params := map[string]inference.MediaParameter{
		"speed":        {Type: "range", Min: &minSpeed, Max: &maxSpeed, Default: "1"},
		"instructions": {Type: "text"},
	}
	if voices, def := resolveVoiceEnum(m.ID, m.SupportedVoices); len(voices) > 0 {
		params["voice"] = inference.MediaParameter{Type: "enum", Values: voices, Default: def}
	}
	return inference.MediaModel{
		Ref:    m.ID,
		Name:   name,
		Maker:  maker,
		Blurb:  derefString(m.Description),
		Kind:   inference.MediaKindVoice,
		Params: params,
		Price:  resolveVoicePrice(m),
	}
}

func normalizeTranscribeModel(m components.Model) inference.MediaModel {
	name, maker := splitModelName(m.ID, m.Name)
	price := inference.MediaPrice{Unit: "second", Estimate: "unavailable"}
	if rate, ok := parsePositiveRat(m.Pricing.Prompt); ok {
		formatted := formatRat(rate)
		price = inference.MediaPrice{Unit: "second", RateUSD: formatted, RateUnit: "second", Estimate: "exact"}
	}
	return inference.MediaModel{
		Ref:    m.ID,
		Name:   name,
		Maker:  maker,
		Blurb:  derefString(m.Description),
		Kind:   inference.MediaKindTranscribe,
		Params: map[string]inference.MediaParameter{},
		Price:  price,
	}
}

func resolveMusicPrice(m components.Model) inference.MediaPrice {
	if m.Pricing.Request != nil {
		if rate, ok := parsePositiveRat(*m.Pricing.Request); ok {
			formatted := formatRat(rate)
			return inference.MediaPrice{Unit: "request", RateUSD: formatted, RateUnit: "request", Estimate: "exact"}
		}
	}
	if desc := derefString(m.Description); desc != "" {
		if match := descriptionFlatPrice.FindStringSubmatch(desc); len(match) == 3 {
			if rate, ok := parsePositiveRat(match[1]); ok {
				unit := strings.ToLower(match[2])
				formatted := formatRat(rate)
				return inference.MediaPrice{Unit: unit, RateUSD: formatted, RateUnit: unit, Estimate: "exact"}
			}
		}
	}
	return inference.MediaPrice{Unit: "song", Estimate: "unavailable"}
}

func resolveVoicePrice(m components.Model) inference.MediaPrice {
	promptRate, hasPrompt := parsePositiveRat(m.Pricing.Prompt)
	completionRate, hasCompletion := parsePositiveRat(m.Pricing.Completion)
	switch {
	case hasPrompt && !hasCompletion:
		formatted := formatRat(promptRate)
		return inference.MediaPrice{Unit: "character", RateUSD: formatted, RateUnit: "character", Estimate: "exact"}
	case hasPrompt && hasCompletion:
		// Token-billed TTS (e.g. Gemini TTS at 25 audio tokens/s): conservative
		// upper-bound per-character reservation = 1 prompt token + 3 audio output tokens.
		est := new(big.Rat).Mul(completionRate, big.NewRat(3, 1))
		est.Add(est, promptRate)
		formatted := formatRat(est)
		return inference.MediaPrice{Unit: "character", RateUSD: formatted, RateUnit: "character", Estimate: "estimated"}
	default:
		return inference.MediaPrice{Unit: "character", Estimate: "unavailable"}
	}
}

func splitModelName(id, rawName string) (name, maker string) {
	name = strings.TrimSpace(rawName)
	if m, rest, ok := strings.Cut(name, ":"); ok {
		maker = strings.TrimSpace(m)
		if trimmed := strings.TrimSpace(rest); trimmed != "" {
			name = trimmed
		}
		return name, maker
	}
	if author, _, ok := strings.Cut(id, "/"); ok && strings.TrimSpace(author) != "" {
		return name, strings.TrimSpace(author)
	}
	return name, name
}

func parsePositiveRat(raw string) (*big.Rat, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.HasPrefix(trimmed, "-") {
		return nil, false
	}
	r, ok := new(big.Rat).SetString(trimmed)
	if !ok || r.Sign() <= 0 {
		return nil, false
	}
	return r, true
}

func derefString(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}
