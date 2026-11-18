package media

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func imagesServer(t *testing.T) *httptest.Server {
	t.Helper()
	provider := &inferencetest.Images{
		Catalog: func(context.Context) ([]inference.ImageModel, error) {
			return []inference.ImageModel{inferencetest.ImageModel()}, nil
		},
		Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
			return inference.ImageResult{Images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}, Usage: inference.Usage{Cost: "0.13"}}, nil
		},
	}
	registry, err := inference.NewRegistry(inference.Provider{Name: "openrouter", Images: provider, ImageCatalog: provider})
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := inference.NewGateway(inference.GatewayConfig{
		Registry: registry, Policy: inference.Policy{DefaultProvider: "openrouter", Allowed: []string{"openrouter:google/*"}},
		Ledger: &inferencetest.Ledger{}, Idempotency: &inferencetest.IdempotencyStore{}, MediaBlobs: &inferencetest.MediaBlobs{},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gateway.Stop)
	handler := &Handler{Service: &Service{Gateway: gateway}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.Images(w, r.WithContext(authmw.WithClerkUserID(r.Context(), "verified-user")))
	}))
	t.Cleanup(server.Close)
	return server
}

func post(t *testing.T, server *httptest.Server, key, accept string) (*http.Response, []byte) {
	t.Helper()
	request, _ := http.NewRequest(http.MethodPost, server.URL, strings.NewReader(`{"model":"openrouter:google/gemini-3-pro-image","prompt":"sunrise","n":2,"params":{}}`))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Idempotency-Key", key)
	if accept != "" {
		request.Header.Set("Accept", accept)
	}
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var body bytes.Buffer
	_, _ = body.ReadFrom(response.Body)
	return response, body.Bytes()
}

func TestOnlyAnExplicitAcceptGetsTheBinaryForm(t *testing.T) {
	server := imagesServer(t)
	png, _ := base64.StdEncoding.DecodeString(inferencetest.PNG)
	for index, accept := range []string{"", "*/*", "application/json", "application/*"} {
		response, body := post(t, server, "generation-accept-"+string(rune('a'+index))+"-12345", accept)
		if got := response.Header.Get("Content-Type"); got != "application/json" || bytes.HasPrefix(body, []byte(BinaryMagic)) {
			t.Fatalf("Accept %q must keep JSON, got %q", accept, got)
		}
		var result struct {
			Images []inference.ImageData `json:"images"`
		}
		if err := json.Unmarshal(body, &result); err != nil || len(result.Images) != 2 || result.Images[0].B64 != inferencetest.PNG {
			t.Fatalf("Accept %q: JSON answer changed: %v", accept, err)
		}
		if response.Header.Get("Vary") != "Accept" {
			t.Fatalf("Vary = %q", response.Header.Get("Vary"))
		}
	}
	response, body := post(t, server, "generation-binary-key-12345", "text/html, "+BinaryMediaType+";q=0.9")
	if response.Header.Get("Content-Type") != BinaryMediaType || !bytes.HasPrefix(body, []byte(BinaryMagic)) {
		t.Fatalf("the explicit type gets the container: %q", response.Header.Get("Content-Type"))
	}
	length := binary.BigEndian.Uint32(body[len(BinaryMagic):])
	manifestEnd := len(BinaryMagic) + 4 + int(length)
	var manifest binaryManifest
	if err := json.Unmarshal(body[len(BinaryMagic)+4:manifestEnd], &manifest); err != nil || len(manifest.Images) != 2 {
		t.Fatalf("manifest = %+v %v", manifest, err)
	}
	if manifest.CostUSD == "" || manifest.ID == "" || manifest.Images[0].Bytes != len(png) {
		t.Fatalf("manifest = %+v", manifest)
	}
	if rest := body[manifestEnd:]; !bytes.Equal(rest, append(append([]byte{}, png...), png...)) {
		t.Fatalf("the images follow the manifest back to back, exactly once each: %d bytes", len(rest))
	}
	// A replay of the same key in the other form carries the same images: one purchase, two forms.
	replay, replayBody := post(t, server, "generation-binary-key-12345", "")
	var asJSON struct {
		Images []inference.ImageData `json:"images"`
	}
	if replay.Header.Get("Idempotency-Replayed") != "true" || json.Unmarshal(replayBody, &asJSON) != nil || len(asJSON.Images) != 2 || asJSON.Images[1].B64 != inferencetest.PNG {
		t.Fatalf("replay in JSON: %q", replayBody)
	}
}

func TestBadBase64FallsBackToJSONInsteadOfFailingAPaidAnswer(t *testing.T) {
	if _, ok := encodeBinary(inference.ImageResponse{Images: []inference.ImageData{{MediaType: "image/png", B64: "!!not base64!!"}}}); ok {
		t.Fatal("an image that cannot be decoded has no binary form")
	}
}

// The exact bytes of a small container. The desktop's tests parse the same hex, so the two
// encoders are held to one layout.
func TestTheContainerLayoutMatchesTheDesktopGolden(t *testing.T) {
	body, ok := encodeBinary(inference.ImageResponse{
		ID: "i", CostUSD: "0.1", Model: "m",
		Images: []inference.ImageData{{MediaType: "image/png", B64: base64.StdEncoding.EncodeToString([]byte{1, 2, 3})}},
	})
	const golden = "4558494d47310d0a000000577b226964223a2269222c22696d61676573223a5b7b226d656469615f74797065223a22696d6167652f706e67222c226279746573223a337d5d2c22636f73745f757364223a22302e31222c226d6f64656c223a226d227d010203"
	if !ok || hex.EncodeToString(body) != golden {
		t.Fatalf("container = %x", body)
	}
}
