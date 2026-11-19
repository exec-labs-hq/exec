package media

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
)

const (
	maxTranscribeMultipartBytes = inference.MaxTranscribeAudioBytes + (1 << 20)
	maxMultipartFieldBytes      = 256
)

// Transcribe accepts multipart/form-data (`audio` up to 25 MiB, `model`, optional `language`)
// and returns word-level timestamps through the metered, idempotent inference gateway.
func (h *Handler) Transcribe(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeFailure(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.", false)
		return
	}
	controller := http.NewResponseController(w)
	if err := controller.SetWriteDeadline(time.Now().Add(inference.AudioCallBudget + audioWriteTimeout)); err != nil {
		fail(w, r, &inference.Error{Kind: inference.KindInternal})
		return
	}
	defer controller.SetWriteDeadline(time.Time{})

	req, err := readTranscribeMultipart(w, r)
	if err != nil {
		fail(w, r, err)
		return
	}
	owner := inference.Owner{UserID: auth.UserID, OrganizationID: auth.ActiveOrganizationID}
	response, replayed, err := h.Service.Transcribe(r.Context(), owner, r.Header.Get("Idempotency-Key"), req)
	if err != nil {
		fail(w, r, err)
		return
	}
	if replayed {
		w.Header().Set("Idempotency-Replayed", "true")
	}
	if err := controller.SetWriteDeadline(time.Now().Add(audioWriteTimeout)); err != nil {
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func readTranscribeMultipart(w http.ResponseWriter, r *http.Request) (inference.TranscribeRequest, error) {
	r.Body = http.MaxBytesReader(w, r.Body, maxTranscribeMultipartBytes)
	reader, err := r.MultipartReader()
	if err != nil {
		return inference.TranscribeRequest{}, &inference.Error{Kind: inference.KindInvalidRequest, Detail: "multipart form-data is required"}
	}
	var (
		req      inference.TranscribeRequest
		filename string
		partType string
		gotAudio bool
	)
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return inference.TranscribeRequest{}, classifyMultipartErr(err)
		}
		switch part.FormName() {
		case "audio":
			if gotAudio {
				_ = part.Close()
				return inference.TranscribeRequest{}, &inference.Error{Kind: inference.KindInvalidRequest, Detail: "only one audio file is allowed"}
			}
			gotAudio = true
			filename = part.FileName()
			partType = part.Header.Get("Content-Type")
			data, rerr := readBoundedAudio(part, inference.MaxTranscribeAudioBytes)
			_ = part.Close()
			if rerr != nil {
				return inference.TranscribeRequest{}, rerr
			}
			req.Audio = data
		case "model":
			val, rerr := readBoundedField(part)
			if rerr != nil {
				return inference.TranscribeRequest{}, rerr
			}
			req.Model = val
		case "language":
			val, rerr := readBoundedField(part)
			if rerr != nil {
				return inference.TranscribeRequest{}, rerr
			}
			req.Language = val
		default:
			_ = part.Close()
			return inference.TranscribeRequest{}, &inference.Error{Kind: inference.KindInvalidRequest, Detail: "unexpected form field"}
		}
	}
	req.Format = resolveAudioFormat(filename, partType, req.Audio)
	return req, nil
}

func readBoundedAudio(src io.Reader, limit int) ([]byte, error) {
	var out bytes.Buffer
	buf := make([]byte, audioCopyBufferSize)
	written, err := io.CopyBuffer(&out, io.LimitReader(src, int64(limit)+1), buf)
	if err != nil {
		return nil, classifyMultipartErr(err)
	}
	if written > int64(limit) {
		return nil, &inference.Error{Kind: inference.KindTooLarge, Detail: "audio file must be at most 25 MiB"}
	}
	return out.Bytes(), nil
}

func readBoundedField(part io.ReadCloser) (string, error) {
	defer part.Close()
	raw, err := io.ReadAll(io.LimitReader(part, maxMultipartFieldBytes+1))
	if err != nil {
		return "", classifyMultipartErr(err)
	}
	if len(raw) > maxMultipartFieldBytes {
		return "", &inference.Error{Kind: inference.KindInvalidRequest, Detail: "form field is too long"}
	}
	return strings.TrimSpace(string(raw)), nil
}

func classifyMultipartErr(err error) error {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return &inference.Error{Kind: inference.KindTooLarge, Detail: "audio file must be at most 25 MiB"}
	}
	return &inference.Error{Kind: inference.KindInvalidRequest}
}

func resolveAudioFormat(filename, partType string, head []byte) string {
	if ext := strings.TrimPrefix(strings.ToLower(filepath.Ext(filename)), "."); ext != "" {
		return ext
	}
	if format, ok := inference.AudioFormatForMediaType(partType); ok {
		return format
	}
	if format, ok := inference.DetectAudioFormat(head); ok {
		return format
	}
	return ""
}
