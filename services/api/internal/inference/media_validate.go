package inference

import (
	"encoding/base64"
	"math/big"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	MaxImageReferenceBytes = 8 << 20
	MaxImageOutputBytes    = 50 << 20
)

var imageUSD = regexp.MustCompile(`^[0-9]{1,12}(\.[0-9]{1,12})?$`)

func ValidImage(data ImageData, limit int) bool {
	if !slices.Contains([]string{"image/png", "image/jpeg", "image/webp", "image/gif"}, data.MediaType) ||
		len(data.B64) == 0 || len(data.B64) > base64.StdEncoding.EncodedLen(limit) {
		return false
	}
	decoded, err := base64.StdEncoding.Strict().DecodeString(data.B64)
	return err == nil && len(decoded) > 0 && len(decoded) <= limit && http.DetectContentType(decoded) == data.MediaType
}

func (r ImageRequest) Validate() error {
	if strings.TrimSpace(r.Prompt) == "" || !utf8.ValidString(r.Prompt) || utf8.RuneCountInString(r.Prompt) > 4000 {
		return invalid("prompt must have 1 to 4000 characters")
	}
	if r.N < 1 || r.N > 4 {
		return invalid("n must be 1 to 4")
	}
	if len(r.InputReferences) > 4 {
		return invalid("at most four image references are supported")
	}
	for _, ref := range r.InputReferences {
		if !ValidImage(ref, MaxImageReferenceBytes) {
			return invalid("references must be raster images under 8 MiB")
		}
	}
	return nil
}

// EstimateImage applies endpoint defaults and prices using exact decimals.
func EstimateImage(request *ImageRequest, model ImageModel) (string, error) {
	if model.Price.Estimate != "exact" && model.Price.Estimate != "estimated" {
		return "", &Error{Kind: KindModelUnavailable}
	}
	if len(request.InputReferences) > model.MaxRefs {
		return "", invalid("this model does not support that many references")
	}
	values := map[string]*string{"resolution": &request.Params.Resolution, "aspect_ratio": &request.Params.AspectRatio, "quality": &request.Params.Quality}
	for name, value := range values {
		descriptor, supported := model.Params[name]
		if *value == "" {
			*value = descriptor.Default
		}
		if *value != "" && (!supported || descriptor.Type != "enum" || !slices.Contains(descriptor.Values, *value)) {
			return "", invalid("unsupported %s for this model", name)
		}
	}
	if seed := request.Params.Seed; seed != nil {
		descriptor, ok := model.Params["seed"]
		if !ok || (descriptor.Type != "range" && descriptor.Type != "boolean") || (descriptor.Min != nil && float64(*seed) < *descriptor.Min) ||
			(descriptor.Max != nil && float64(*seed) > *descriptor.Max) {
			return "", invalid("unsupported seed for this model")
		}
	}
	price, ok := model.Price.ByResolution[request.Params.Resolution]
	if model.EstimatePrice != nil {
		var err error
		price, request.Size, err = model.EstimatePrice(request.Params)
		if err != nil {
			return "", err
		}
		ok = true
	}
	if !ok || !imageUSD.MatchString(price) {
		return "", &Error{Kind: KindModelUnavailable}
	}
	amount, ok := new(big.Rat).SetString(price)
	if !ok {
		return "", &Error{Kind: KindModelUnavailable}
	}
	if len(request.InputReferences) > 0 && model.ReferencePriceUSD != "" {
		reference, ok := new(big.Rat).SetString(model.ReferencePriceUSD)
		if !ok || reference.Sign() < 0 {
			return "", &Error{Kind: KindModelUnavailable}
		}
		amount.Add(amount, reference.Mul(reference, big.NewRat(int64(len(request.InputReferences)), 1)))
	}
	amount.Mul(amount, big.NewRat(int64(request.N), 1))
	estimate := strings.TrimSuffix(strings.TrimRight(amount.FloatString(12), "0"), ".")
	if !imageUSD.MatchString(estimate) {
		return "", &Error{Kind: KindModelUnavailable}
	}
	return estimate, nil
}
