package voicelive

import (
	"context"
	"encoding/base64"
	"strings"
	"time"
)

const (
	// maxImageBase64 bounds one drawn-on screenshot. The desktop keeps its own picture well under this.
	maxImageBase64 = 384 << 10
	// maxImagesPerSession bounds what one call can spend on pictures.
	maxImagesPerSession = 30
	// minImageGap is the least time between two pictures. The first picture is kept and any picture
	// arriving within the gap is dropped; the client spaces captures so its final picture arrives after the gap.
	minImageGap     = time.Second
	geminiImageMime = "image/jpeg"
)

// handleImage forwards one drawn-on screenshot to the model as a live video frame. A picture is
// context for the question being asked right now, so a picture that cannot be delivered now is
// dropped, never held: it would otherwise be shown late, against a different question. Caller holds mu.
func (s *geminiSession) handleImage(ctx context.Context, f clientFrame) {
	if !s.ready || s.images >= maxImagesPerSession || time.Since(s.imageAt) < minImageGap {
		return
	}
	if len(f.Image) == 0 || len(f.Image) > maxImageBase64 || strings.ContainsAny(f.Image, "\r\n") {
		return
	}
	jpeg, err := base64.StdEncoding.Strict().DecodeString(f.Image)
	if err != nil || len(jpeg) < 3 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 || jpeg[2] != 0xFF {
		return
	}
	if s.sendUp(ctx, map[string]any{"realtimeInput": map[string]any{
		"video": map[string]any{"mimeType": geminiImageMime, "data": f.Image}}}) {
		s.images++
		s.imageAt = time.Now()
	}
}
