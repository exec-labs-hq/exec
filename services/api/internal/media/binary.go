package media

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/exec/api/internal/inference"
)

// BinaryMediaType is the opt-in image response. A client that sends it in Accept gets the image
// bytes as they are, instead of base64 inside JSON. Every other request gets JSON, unchanged.
//
// Layout: the 8 bytes of BinaryMagic, a big-endian uint32 length N, N bytes of JSON manifest (the
// ordinary answer, with each image described by its media type and byte count and no data), then
// the images' bytes back to back in manifest order. The magic can never start a JSON document, so
// a client can tell the two forms apart from the first bytes alone.
const (
	BinaryMediaType = "application/vnd.exec.images+bin"
	BinaryMagic     = "EXIMG1\r\n"
	// maxManifestBytes bounds what a client must buffer before it sees any image byte.
	maxManifestBytes = 64 << 10
)

type binaryImage struct {
	MediaType string `json:"media_type"`
	Bytes     int    `json:"bytes"`
}

type binaryManifest struct {
	ID          string         `json:"id"`
	Images      []binaryImage  `json:"images"`
	CostUSD     string         `json:"cost_usd"`
	Model       string         `json:"model"`
	Status      string         `json:"status,omitempty"`
	Requested   int            `json:"requested,omitempty"`
	FailureCode inference.Kind `json:"failure_code,omitempty"`
}

// wantsBinary is true only when the client names the binary type itself. A wildcard or a missing
// header keeps JSON, so no existing client ever receives it.
func wantsBinary(r *http.Request) bool {
	for _, part := range strings.Split(strings.Join(r.Header.Values("Accept"), ","), ",") {
		if mediaType, _, _ := strings.Cut(strings.TrimSpace(part), ";"); strings.EqualFold(mediaType, BinaryMediaType) {
			return true
		}
	}
	return false
}

// encodeBinary builds the container. It reports false when an image is not valid base64, so the
// caller falls back to JSON and a paid answer is never turned into an error by the new form.
func encodeBinary(response inference.ImageResponse) ([]byte, bool) {
	manifest := binaryManifest{
		ID: response.ID, CostUSD: response.CostUSD, Model: response.Model, Status: response.Status,
		Requested: response.Requested, FailureCode: response.FailureCode,
	}
	var data [][]byte
	for _, image := range response.Images {
		content, err := base64.StdEncoding.DecodeString(image.B64)
		if err != nil || len(content) == 0 {
			return nil, false
		}
		data = append(data, content)
		manifest.Images = append(manifest.Images, binaryImage{MediaType: image.MediaType, Bytes: len(content)})
	}
	encoded, err := json.Marshal(manifest)
	if err != nil || len(encoded) > maxManifestBytes {
		return nil, false
	}
	var body bytes.Buffer
	body.WriteString(BinaryMagic)
	_ = binary.Write(&body, binary.BigEndian, uint32(len(encoded)))
	body.Write(encoded)
	for _, content := range data {
		body.Write(content)
	}
	return body.Bytes(), true
}

// writeImages answers in the form the client asked for. Both forms say they vary by Accept, so a
// shared cache can never hand the wrong one to a client.
func writeImages(w http.ResponseWriter, r *http.Request, response inference.ImageResponse) {
	w.Header().Add("Vary", "Accept")
	if wantsBinary(r) {
		if body, ok := encodeBinary(response); ok {
			w.Header().Set("Content-Type", BinaryMediaType)
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(body)
			return
		}
	}
	writeJSON(w, http.StatusOK, response)
}
