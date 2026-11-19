package inference

import (
	"encoding/base64"
	"math"
	"math/big"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

func (r AudioRequest) Validate() error {
	if strings.TrimSpace(r.Model) == "" {
		return invalid("model is required")
	}
	switch r.Kind {
	case MediaKindMusic, MediaKindSFX:
		if strings.TrimSpace(r.Prompt) == "" || !utf8.ValidString(r.Prompt) || utf8.RuneCountInString(r.Prompt) > maxAudioPromptChars {
			return invalid("prompt must have 1 to %d characters", maxAudioPromptChars)
		}
		if strings.TrimSpace(r.Text) != "" {
			return invalid("text is only supported for voice")
		}
		if len(r.InputReferences) > 0 {
			return invalid("input_references are only supported for voice")
		}
	case MediaKindVoice:
		if strings.TrimSpace(r.Text) == "" || !utf8.ValidString(r.Text) || utf8.RuneCountInString(r.Text) > maxVoiceTextChars {
			return invalid("text must have 1 to %d characters", maxVoiceTextChars)
		}
		if strings.TrimSpace(r.Prompt) != "" {
			return invalid("prompt is only supported for music and sfx")
		}
		if len(r.InputReferences) > maxAudioReferences {
			return invalid("at most %d audio references are supported", maxAudioReferences)
		}
		for _, ref := range r.InputReferences {
			if err := validateAudioReference(ref); err != nil {
				return err
			}
		}
	default:
		return invalid("kind must be music, voice, or sfx")
	}
	return nil
}

func validateAudioReference(ref AudioReference) error {
	if _, ok := AudioFormatForMediaType(ref.MediaType); !ok {
		return invalid("unsupported audio reference media_type")
	}
	if len(ref.B64) == 0 || len(ref.B64) > base64.StdEncoding.EncodedLen(MaxAudioReferenceBytes) {
		return invalid("audio reference exceeds size limit")
	}
	decoded, err := base64.StdEncoding.Strict().DecodeString(ref.B64)
	if err != nil || len(decoded) == 0 || len(decoded) > MaxAudioReferenceBytes {
		return invalid("invalid audio reference base64")
	}
	return nil
}

// EstimateAudio applies model defaults, validates params against the model catalog,
// and computes an exact decimal USD admission estimate. Unknown price always refuses.
func EstimateAudio(request *AudioRequest, model MediaModel) (string, error) {
	if model.Price.Estimate != "exact" && model.Price.Estimate != "estimated" {
		return "", &Error{Kind: KindModelUnavailable}
	}
	if err := applyAudioParams(request, model); err != nil {
		return "", err
	}
	if model.EstimatePrice != nil {
		price, err := model.EstimatePrice(*request)
		if err != nil {
			return "", err
		}
		if !imageUSD.MatchString(price) {
			return "", &Error{Kind: KindModelUnavailable}
		}
		return price, nil
	}
	rate, ok := parseDecimalRate(model.Price.RateUSD)
	if !ok || rate.Sign() <= 0 {
		return "", &Error{Kind: KindModelUnavailable}
	}
	var amount *big.Rat
	switch request.Kind {
	case MediaKindMusic, MediaKindSFX:
		amount = new(big.Rat).Set(rate)
	case MediaKindVoice:
		chars := int64(utf8.RuneCountInString(request.Text))
		amount = new(big.Rat).Mul(rate, big.NewRat(chars, 1))
	default:
		return "", invalid("unsupported audio kind")
	}
	return formatDecimalEstimate(amount)
}

func applyAudioParams(request *AudioRequest, model MediaModel) error {
	switch request.Kind {
	case MediaKindMusic, MediaKindSFX:
		if request.Params.Voice != "" || request.Params.Speed != nil || request.Params.Instructions != "" {
			return invalid("voice parameters are not supported for %s", request.Kind)
		}
		lengthDesc, ok := model.Params["length_s"]
		if request.Params.LengthS == nil && ok && lengthDesc.Default != "" {
			if def, err := strconv.Atoi(lengthDesc.Default); err == nil {
				request.Params.LengthS = &def
			}
		}
		if request.Params.LengthS != nil {
			v := float64(*request.Params.LengthS)
			if !ok || lengthDesc.Type != "range" || (lengthDesc.Min != nil && v < *lengthDesc.Min) || (lengthDesc.Max != nil && v > *lengthDesc.Max) {
				return invalid("unsupported length_s for this model")
			}
		}
		if request.Params.Instrumental == nil {
			def := true
			if instDesc, ok := model.Params["instrumental"]; ok && instDesc.Default == "false" {
				def = false
			}
			request.Params.Instrumental = &def
		}
	case MediaKindVoice:
		if request.Params.LengthS != nil || request.Params.Instrumental != nil {
			return invalid("music parameters are not supported for voice")
		}
		if voiceDesc, ok := model.Params["voice"]; ok {
			if request.Params.Voice == "" {
				request.Params.Voice = voiceDesc.Default
			}
			if request.Params.Voice != "" && (voiceDesc.Type != "enum" || (len(voiceDesc.Values) > 0 && !slices.Contains(voiceDesc.Values, request.Params.Voice))) {
				return invalid("unsupported voice for this model")
			}
		} else if request.Params.Voice != "" {
			return invalid("unsupported voice for this model")
		}
		if speed := request.Params.Speed; speed != nil {
			speedDesc, ok := model.Params["speed"]
			if !ok || speedDesc.Type != "range" || math.IsNaN(*speed) || math.IsInf(*speed, 0) ||
				(speedDesc.Min != nil && *speed < *speedDesc.Min) || (speedDesc.Max != nil && *speed > *speedDesc.Max) {
				return invalid("unsupported speed for this model")
			}
		}
		if request.Params.Instructions != "" {
			instDesc, ok := model.Params["instructions"]
			if !ok || instDesc.Type != "text" || !utf8.ValidString(request.Params.Instructions) || utf8.RuneCountInString(request.Params.Instructions) > maxVoiceInstructionsChars {
				return invalid("unsupported instructions for this model")
			}
		}
	}
	return nil
}

func (r TranscribeRequest) Validate() error {
	if strings.TrimSpace(r.Model) == "" {
		return invalid("model is required")
	}
	if len(r.Audio) == 0 {
		return invalid("audio file is required")
	}
	if len(r.Audio) > MaxTranscribeAudioBytes {
		return &Error{Kind: KindTooLarge, Detail: "audio file must be at most 25 MiB"}
	}
	format := strings.ToLower(strings.TrimSpace(r.Format))
	if !slices.Contains(allowedAudioFormats, format) {
		return invalid("unsupported audio format")
	}
	if r.Language != "" && (!utf8.ValidString(r.Language) || len(r.Language) > 16) {
		return invalid("language must be a valid short code")
	}
	if format == "wav" {
		if dur, ok := probeWAVDurationSeconds(r.Audio); ok && dur > MaxTranscribeDurationSeconds {
			return invalid("audio duration exceeds 10 minute limit")
		}
	}
	return nil
}

func EstimateTranscribe(request TranscribeRequest, model MediaModel) (string, error) {
	if model.Price.Estimate != "exact" && model.Price.Estimate != "estimated" {
		return "", &Error{Kind: KindModelUnavailable}
	}
	rate, ok := parseDecimalRate(model.Price.RateUSD)
	if !ok || rate.Sign() <= 0 {
		return "", &Error{Kind: KindModelUnavailable}
	}
	seconds := int64(MaxTranscribeDurationSeconds)
	if strings.EqualFold(request.Format, "wav") {
		if dur, ok := probeWAVDurationSeconds(request.Audio); ok && dur > 0 {
			seconds = min(int64(math.Ceil(dur)), MaxTranscribeDurationSeconds)
		}
	}
	return formatDecimalEstimate(new(big.Rat).Mul(rate, big.NewRat(max(seconds, 1), 1)))
}

func parseDecimalRate(text string) (*big.Rat, bool) {
	if !imageUSD.MatchString(text) {
		return nil, false
	}
	r, ok := new(big.Rat).SetString(text)
	return r, ok
}

func formatDecimalEstimate(amount *big.Rat) (string, error) {
	if amount == nil || amount.Sign() < 0 {
		return "", &Error{Kind: KindModelUnavailable}
	}
	est := strings.TrimSuffix(strings.TrimRight(amount.FloatString(12), "0"), ".")
	if est == "" || !imageUSD.MatchString(est) {
		return "", &Error{Kind: KindModelUnavailable}
	}
	return est, nil
}
