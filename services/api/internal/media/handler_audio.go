package media

import (
	"io"
	"log/slog"
	"net/http"
	"time"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
)

const (
	audioRequestBytes   = 24 << 20
	audioCopyBufferSize = 32 * 1024
	audioWriteTimeout   = 30 * time.Second
)

// Audio streams generated music, voice, or sound effects with bounded memory
// (32 KiB copy buffer), per-write deadlines, client-disconnect cancellation,
// and guaranteed ledger settlement in a defer.
func (h *Handler) Audio(w http.ResponseWriter, r *http.Request) {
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

	if err := setReadDeadline(controller, time.Now().Add(uploadReadTimeout)); err != nil {
		fail(w, r, &inference.Error{Kind: inference.KindInternal})
		return
	}
	defer func() { _ = setReadDeadline(controller, time.Time{}) }()

	var request inference.AudioRequest
	if err := decodeWithLimit(w, r, &request, audioRequestBytes); err != nil {
		fail(w, r, err)
		return
	}
	_ = setReadDeadline(controller, time.Time{})
	owner := inference.Owner{UserID: auth.UserID, OrganizationID: auth.ActiveOrganizationID}
	session, err := h.Service.StartAudio(r.Context(), owner, r.Header.Get("Idempotency-Key"), request)
	if err != nil {
		fail(w, r, err)
		return
	}
	defer func() { _ = session.Close() }()

	header := w.Header()
	header.Set("Content-Type", session.ContentType())
	header.Set("X-Exec-Generation-Id", session.ID())
	header.Set("X-Exec-Model", session.Model())
	header.Set("Cache-Control", "no-store")
	header.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	dst := &streamFlushWriter{w: w, controller: controller, timeout: audioWriteTimeout}
	buf := make([]byte, audioCopyBufferSize)
	_, copyErr := io.CopyBuffer(dst, session, buf)
	if copyErr != nil {
		session.Finish(copyErr)
		_ = session.Close()
		// Abort the chunked HTTP response on upstream failure after bytes started
		// so the client sees a truncated stream error rather than a clean EOF.
		if r.Context().Err() == nil && dst.writeErr == nil {
			slog.ErrorContext(r.Context(), "media audio stream copy failed", "code", "media_stream_interrupted", "error", copyErr)
			panic(http.ErrAbortHandler)
		}
		return
	}
	session.Finish(nil)
}

type streamFlushWriter struct {
	w          http.ResponseWriter
	controller *http.ResponseController
	timeout    time.Duration
	writeErr   error
}

func (s *streamFlushWriter) Write(p []byte) (int, error) {
	if err := s.controller.SetWriteDeadline(time.Now().Add(s.timeout)); err != nil {
		s.writeErr = err
		return 0, err
	}
	n, err := s.w.Write(p)
	if err != nil {
		s.writeErr = err
		return n, err
	}
	if err := s.controller.Flush(); err != nil {
		s.writeErr = err
		return n, err
	}
	return n, nil
}
