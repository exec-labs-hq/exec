package voicelive

import (
	"encoding/base64"
	"strings"
	"testing"
	"time"
)

var jpegBytes = []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F'}

func imageFrame(data string) string {
	return `{"type":"session.input_image.append","image":"` + data + `"}`
}

func jpegBase64() string { return base64.StdEncoding.EncodeToString(jpegBytes) }

// The drawn-on screenshot reaches the model as a live video frame, byte for byte.
func TestImageIsForwardedAsAVideoFrame(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, imageFrame(jpegBase64()))
	video := g.waitFor(2)[1]["realtimeInput"].(map[string]any)["video"].(map[string]any)
	if video["mimeType"] != "image/jpeg" || video["data"] != jpegBase64() {
		t.Fatalf("video = %v", video)
	}
}

// Anything that is not a bounded JPEG is dropped without ending the call.
func TestImageThatIsNotAJpegIsDropped(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	for _, bad := range []string{
		"", "not base64!", base64.StdEncoding.EncodeToString([]byte("GIF89a")),
		strings.Repeat("A", maxImageBase64+4),
	} {
		send(t, conn, ctx, imageFrame(bad))
	}
	settle()
	if g.count() != 1 {
		t.Fatalf("upstream got %d frames, want only the setup", g.count())
	}
	send(t, conn, ctx, imageFrame(jpegBase64()))
	g.waitFor(2) // the session still works
}

// Base64 with embedded line breaks or non-zero padding bits is rejected instead of forwarded raw.
func TestImageRejectsNewlinesAndNonStrictBase64(t *testing.T) {
	valid := jpegBase64()
	nonZeroPad := valid[:len(valid)-3] + "h=="
	for name, bad := range map[string]string{
		"lf":           valid[:4] + "\n" + valid[4:],
		"crlf":         valid[:4] + "\r\n" + valid[4:],
		"non-zero pad": nonZeroPad,
	} {
		t.Run(name, func(t *testing.T) {
			g := newGemini(t)
			conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
			send(t, conn, ctx, string(marshal(map[string]any{"type": "session.input_image.append", "image": bad})))
			settle()
			if g.count() != 1 {
				t.Fatalf("malformed base64 (%s) reached upstream: %d frames", name, g.count())
			}
		})
	}
}

// Two drawings within a second are one gesture: the first is kept, so the model is not flooded.
func TestImagesAreRateLimited(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, imageFrame(jpegBase64()))
	send(t, conn, ctx, imageFrame(jpegBase64()))
	g.waitFor(2)
	settle()
	if g.count() != 2 {
		t.Fatalf("upstream got %d frames, want setup and one image", g.count())
	}
	time.Sleep(minImageGap)
	send(t, conn, ctx, imageFrame(jpegBase64()))
	g.waitFor(3)
}

// The OpenAI-style upstream has no picture event, so the relay keeps it to itself there.
func TestImageEventIsNotForwardedToOpenAI(t *testing.T) {
	if !presenceEvent([]byte(imageFrame(jpegBase64()))) {
		t.Fatal("the picture event would reach an upstream that cannot take it")
	}
	if !allowedClientEvent([]byte(imageFrame(jpegBase64()))) {
		t.Fatal("the picture event is not allowed")
	}
}
