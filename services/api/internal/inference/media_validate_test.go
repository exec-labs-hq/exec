package inference_test

import (
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func TestCanvasImagesValidationAndExactEstimates(t *testing.T) {
	model := inferencetest.ImageModel()
	request := imageRequest()
	request.Params.Resolution = "4K"
	estimate, err := inference.EstimateImage(&request, model)
	if err != nil || estimate != "0.48" {
		t.Fatalf("estimate=%s err=%v", estimate, err)
	}
	request.Params.Resolution = "8K"
	if _, err := inference.EstimateImage(&request, model); err == nil {
		t.Fatal("unsupported resolution admitted")
	}
	for _, image := range []inference.ImageData{{MediaType: "image/png", B64: "not-base64"}, {MediaType: "image/svg+xml", B64: inferencetest.PNG}, {MediaType: "image/jpeg", B64: inferencetest.PNG}, {MediaType: "image/png", B64: "cGxhaW4gdGV4dA=="}} {
		if inference.ValidImage(image, inference.MaxImageOutputBytes) {
			t.Fatalf("invalid image accepted: %#v", image)
		}
	}
	if !inference.ValidImage(inference.ImageData{MediaType: "image/png", B64: inferencetest.PNG}, inference.MaxImageReferenceBytes) {
		t.Fatal("fixture image not valid")
	}
	request = imageRequest()
	request.N = 5
	if request.Validate() == nil {
		t.Fatal("unbounded output count")
	}
	request = imageRequest()
	request.Prompt = ""
	if request.Validate() == nil {
		t.Fatal("empty prompt")
	}
}
