package media

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
)

const requestBytes = 48 << 20

type Handler struct{ Service *Service }

func (h *Handler) Models(w http.ResponseWriter, r *http.Request) {
	if _, ok := authmw.Auth(r); !ok {
		writeFailure(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.", false)
		return
	}
	rawKind := strings.TrimSpace(r.URL.Query().Get("kind"))
	kind := inference.MediaKindImage
	if rawKind != "" {
		kind = inference.MediaKind(rawKind)
		if !kind.Valid() {
			fail(w, r, &inference.Error{Kind: inference.KindInvalidRequest})
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if kind == inference.MediaKindImage {
		result, err := h.Service.Models(ctx)
		if err != nil {
			fail(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, result)
		return
	}
	result, err := h.Service.MediaModels(ctx, kind)
	if err != nil {
		fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (h *Handler) Images(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeFailure(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.", false)
		return
	}
	// Acquire connection write-deadline support before spending. Large image
	// responses must fail closed if the HTTP stack cannot bound stalled clients.
	controller := http.NewResponseController(w)
	if err := controller.SetWriteDeadline(time.Now().Add(inference.ImageCallBudget + 30*time.Second)); err != nil {
		fail(w, r, &inference.Error{Kind: inference.KindInternal})
		return
	}
	defer controller.SetWriteDeadline(time.Time{})
	var request inference.ImageRequest
	if err := decode(w, r, &request); err != nil {
		fail(w, r, err)
		return
	}
	response, replayed, err := h.Service.Generate(r.Context(), inference.Owner{UserID: auth.UserID, OrganizationID: auth.ActiveOrganizationID}, r.Header.Get("Idempotency-Key"), request)
	if err != nil {
		fail(w, r, err)
		return
	}
	if replayed {
		w.Header().Set("Idempotency-Replayed", "true")
	}
	if err := controller.SetWriteDeadline(time.Now().Add(30 * time.Second)); err != nil {
		return
	}
	writeImages(w, r, response)
}

func decode(w http.ResponseWriter, r *http.Request, dst any) error {
	return decodeWithLimit(w, r, dst, requestBytes)
}

func decodeWithLimit(w http.ResponseWriter, r *http.Request, dst any, limit int64) error {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		return &inference.Error{Kind: inference.KindInvalidRequest}
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return &inference.Error{Kind: inference.KindTooLarge}
		}
		return &inference.Error{Kind: inference.KindInvalidRequest}
	}
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		return &inference.Error{Kind: inference.KindInvalidRequest}
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
