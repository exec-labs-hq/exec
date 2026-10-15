package inference

import (
	"context"
	"math/big"
	"strings"
)

// Admit the whole batch before purchasing. Each row owns exactly one provider
// POST and settles independently, including when another output fails.
func (g *Gateway) generateImage(ctx context.Context, owner Owner, request ImageRequest, ref ModelRef, provider Provider) (ImageResponse, bool, error) {
	models, err := provider.ImageCatalog.ImageModels(ctx)
	if err != nil {
		return ImageResponse{}, false, &Error{Kind: KindModelUnavailable, Provider: ref.Provider}
	}
	var model *ImageModel
	for i := range models {
		if models[i].Ref == ref.Model || models[i].Ref == ref.String() {
			model = &models[i]
			break
		}
	}
	if model == nil {
		return ImageResponse{}, false, &Error{Kind: KindModelUnavailable, Provider: ref.Provider}
	}
	count := request.N
	request.N = 1
	estimate, err := EstimateImage(&request, *model)
	if err != nil {
		return ImageResponse{}, false, err
	}
	meters := make([]*meter, 0, count)
	for range count {
		m, err := g.beginEstimated(ctx, owner, OperationImage, ref, request.Model, estimate)
		if err != nil {
			for _, admitted := range meters {
				admitted.finish(Outcome{Status: OutcomeError, Cost: CostNone, ErrorCode: string(AsError(err).Kind)})
				admitted.release()
			}
			return ImageResponse{}, false, err
		}
		meters = append(meters, m)
	}
	request.Model, request.ProviderTag = ref.Model, model.ProviderTag
	type output struct {
		result ImageResult
		err    error
	}
	results := make(chan struct {
		index int
		output
	}, count)
	for index, m := range meters {
		go func(index int, m *meter) {
			defer m.release()
			result, err := callImageProvider(m.ctx, provider.Images, request)
			if err == nil && (len(result.Images) != 1 || !ValidImage(result.Images[0], MaxImageOutputBytes)) {
				err = &Error{Kind: KindBadResponse, Provider: ref.Provider}
			}
			if err != nil {
				failure := g.failure(ref, err)
				if imageUSD.MatchString(result.Usage.Cost) {
					m.finish(Outcome{Status: OutcomeError, Cost: CostReported, ProviderRequestID: result.ProviderRequestID, ModelResolved: ref.Model, Usage: result.Usage, ErrorCode: string(failure.Kind)})
				} else {
					m.fail(failure, result.ProviderRequestID, ref.Model, len(result.Images) > 0 || result.Usage.Cost != "")
				}
			} else {
				m.succeed(result.ProviderRequestID, ref.Model, result.Usage)
			}
			results <- struct {
				index int
				output
			}{index, output{result, err}}
		}(index, m)
	}
	ordered := make([]output, count)
	for range count {
		received := <-results
		ordered[received.index] = received.output
	}
	response := ImageResponse{ID: meters[0].entry.ID, Model: ref.String(), Images: []ImageData{}}
	purchased, knownCost := false, true
	total := new(big.Rat)
	var failure error
	for _, output := range ordered {
		// Paid evidence overrides a refusal classification, including reported charges
		// on failures. An unknown sibling cost must not become a success-only subtotal.
		mayBePurchased := output.err == nil || output.result.Usage.Cost != "" || len(output.result.Images) > 0 || !AsError(output.err).Kind.provablyNotPurchased()
		if mayBePurchased {
			purchased = true
			cost, ok := new(big.Rat).SetString(output.result.Usage.Cost)
			if !ok || !imageUSD.MatchString(output.result.Usage.Cost) {
				knownCost = false
			} else {
				total.Add(total, cost)
			}
		}
		if output.err != nil {
			if failure == nil {
				failure = g.failure(ref, output.err)
			}
			continue
		}
		response.Images = append(response.Images, output.result.Images...)
	}
	if knownCost {
		response.CostUSD = strings.TrimSuffix(strings.TrimRight(total.FloatString(12), "0"), ".")
	}
	return response, purchased, failure
}
