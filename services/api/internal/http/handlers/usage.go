package handlers

import (
	"net/http"
	"time"

	"github.com/google/uuid"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/usage"
)

type Usage struct{ Repository *usage.Repository }

func (h *Usage) Get(w http.ResponseWriter, r *http.Request) {
	p, ok := authmw.Principal(r)
	if !ok {
		writeError(w, r, 401, "unauthorized", "Authentication is required.")
		return
	}
	to := time.Now().UTC()
	from := to.Add(-30 * 24 * time.Hour)
	var err error
	if raw := r.URL.Query().Get("to"); raw != "" {
		to, err = time.Parse(time.RFC3339, raw)
		if err != nil {
			writeError(w, r, 400, "invalid_request", "Usage time range is invalid.")
			return
		}
	}
	if raw := r.URL.Query().Get("from"); raw != "" {
		from, err = time.Parse(time.RFC3339, raw)
		if err != nil {
			writeError(w, r, 400, "invalid_request", "Usage time range is invalid.")
			return
		}
	}
	var threadID *uuid.UUID
	if raw := r.URL.Query().Get("thread_id"); raw != "" {
		parsed, parseErr := uuid.Parse(raw)
		if parseErr != nil {
			writeError(w, r, 400, "invalid_request", "Usage thread identifier is invalid.")
			return
		}
		threadID = &parsed
	}
	summary, err := h.Repository.Summary(r.Context(), p.UserID, from, to, r.URL.Query().Get("group_by"), threadID)
	if err != nil {
		writeError(w, r, 400, "invalid_request", "Usage query is invalid.")
		return
	}
	writeJSON(w, 200, map[string]any{"usage": summary})
}
