package inference

import (
	"context"
	"io"
)

// MediaKind identifies a supported media generation or transcription capability.
// Video generation is intentionally deferred (D11) and must not be added here.
type MediaKind string

const (
	MediaKindImage      MediaKind = "image"
	MediaKindMusic      MediaKind = "music"
	MediaKindVoice      MediaKind = "voice"
	MediaKindSFX        MediaKind = "sfx"
	MediaKindTranscribe MediaKind = "transcribe"
)

func (k MediaKind) Valid() bool {
	switch k {
	case MediaKindImage, MediaKindMusic, MediaKindVoice, MediaKindSFX, MediaKindTranscribe:
		return true
	default:
		return false
	}
}

func (k MediaKind) Operation() (Operation, bool) {
	switch k {
	case MediaKindImage:
		return OperationImage, true
	case MediaKindMusic:
		return OperationMusic, true
	case MediaKindVoice:
		return OperationVoice, true
	case MediaKindSFX:
		return OperationSFX, true
	case MediaKindTranscribe:
		return OperationTranscribe, true
	default:
		return "", false
	}
}

// AudioGenerator streams one paid audio generation call. Adapters never retry it.
type AudioGenerator interface {
	GenerateAudio(context.Context, AudioRequest) (AudioStream, error)
}

// AudioStream delivers audio bytes incrementally without buffering the whole payload.
type AudioStream interface {
	io.ReadCloser
	ContentType() string
	Model() string
	ProviderRequestID() string
	Usage() Usage
}

// Transcriber runs one paid speech-to-text request. Adapters never retry it.
type Transcriber interface {
	Transcribe(context.Context, TranscribeRequest) (TranscribeResult, error)
}

// PCMTranscriber recognizes finalized desktop dictation without caption timestamps.
type PCMTranscriber interface {
	TranscribePCM(ctx context.Context, model string, pcm []byte, language string) (string, Usage, error)
}

// MediaCatalog lists provider media models for a given MediaKind.
type MediaCatalog interface {
	MediaModels(context.Context, MediaKind) ([]MediaModel, error)
}

// ImageGenerator buys one image request. Adapters never retry it.
type ImageGenerator interface {
	GenerateImage(context.Context, ImageRequest) (ImageResult, error)
}

type ImageCatalog interface {
	ImageModels(context.Context) ([]ImageModel, error)
}

type ImageParams struct {
	Resolution  string `json:"resolution,omitempty"`
	AspectRatio string `json:"aspect_ratio,omitempty"`
	Quality     string `json:"quality,omitempty"`
	Seed        *int64 `json:"seed,omitempty"`
}

type ImageData struct {
	MediaType string `json:"media_type"`
	B64       string `json:"b64"`
}

type ImageRequest struct {
	Model           string      `json:"model"`
	Prompt          string      `json:"prompt"`
	N               int         `json:"n"`
	Params          ImageParams `json:"params"`
	InputReferences []ImageData `json:"input_references,omitempty"`
	ProviderTag     string      `json:"-"`
	Size            string      `json:"-"`
}

type ImageResult struct {
	ProviderRequestID string
	Model             string
	Images            []ImageData
	Usage             Usage
}

// ImageResponse carries the ledger id. Missing provider cost stays unknown.
type ImageResponse struct {
	ID      string      `json:"id"`
	Images  []ImageData `json:"images"`
	CostUSD string      `json:"cost_usd"`
	Model   string      `json:"model"`
	// Present only for a replayable incomplete batch; ordinary responses stay compatible.
	Status      string `json:"status,omitempty"`
	Requested   int    `json:"requested,omitempty"`
	FailureCode Kind   `json:"failure_code,omitempty"`
}

type ImageParameter struct {
	Type    string   `json:"type"`
	Values  []string `json:"values,omitempty"`
	Default string   `json:"default,omitempty"`
	Min     *float64 `json:"min,omitempty"`
	Max     *float64 `json:"max,omitempty"`
}

type ImagePrice struct {
	Unit         string            `json:"unit"`
	ByResolution map[string]string `json:"by_resolution"`
	Estimate     string            `json:"estimate"`
	RateUSD      string            `json:"rate_usd,omitempty"`
	RateUnit     string            `json:"rate_unit,omitempty"`
}

type ImageModel struct {
	Ref      string                    `json:"ref"`
	Name     string                    `json:"name"`
	Maker    string                    `json:"maker"`
	Featured bool                      `json:"featured"`
	Rank     int                       `json:"rank"`
	Blurb    string                    `json:"blurb"`
	Modes    []string                  `json:"modes"`
	MaxRefs  int                       `json:"max_refs"`
	Params   map[string]ImageParameter `json:"params"`
	Price    ImagePrice                `json:"price"`
	// ProviderTag binds admission to the definitively priced endpoint.
	ProviderTag       string                                               `json:"-"`
	ReferencePriceUSD string                                               `json:"-"`
	EstimatePrice     func(ImageParams) (priceUSD, size string, err error) `json:"-"`
}

// MediaParameter shares the parameter descriptor contract across all media kinds.
type MediaParameter = ImageParameter

type MediaPrice struct {
	Unit     string `json:"unit"`
	RateUSD  string `json:"rate_usd,omitempty"`
	RateUnit string `json:"rate_unit,omitempty"`
	Estimate string `json:"estimate"`
}

type MediaModel struct {
	Ref           string                             `json:"ref"`
	Name          string                             `json:"name"`
	Maker         string                             `json:"maker"`
	Featured      bool                               `json:"featured"`
	Rank          int                                `json:"rank"`
	Blurb         string                             `json:"blurb"`
	Kind          MediaKind                          `json:"kind"`
	Experimental  bool                               `json:"experimental,omitempty"`
	Params        map[string]MediaParameter          `json:"params"`
	Price         MediaPrice                         `json:"price"`
	EstimatePrice func(AudioRequest) (string, error) `json:"-"`
}
