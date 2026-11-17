package inference

import (
	"context"
)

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
