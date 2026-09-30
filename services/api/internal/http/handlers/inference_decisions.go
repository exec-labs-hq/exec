package handlers

import (
	"net/http"
	"strings"

	"github.com/exec/api/internal/inference"
)

const (
	idempotencyKeyHeader     = "Idempotency-Key"
	idempotentReplayedHeader = "Idempotent-Replayed"
)

// Decide answers typed questions (POST /v1/inference/decisions). It runs inside
// the finite request budget: decision models answer in about a second.
//
// With an Idempotency-Key the decision is bought at most once per user and key:
// a retry replays the recorded answer (Idempotent-Replayed: true). A keyed call
// outlives a caller that gives up, so its answer is there for the retry.
func (h *Inference) Decide(w http.ResponseWriter, r *http.Request) {
	owner, ok := h.owner(w, r)
	if !ok {
		return
	}
	var request inference.DecisionRequest
	if !h.decode(w, r, &request, decisionRequestBytes) {
		return
	}
	var (
		response inference.DecisionResponse
		replayed bool
		err      error
	)
	if keys := r.Header.Values(idempotencyKeyHeader); len(keys) > 0 {
		// A repeated header is ambiguous, so it is refused as an invalid key.
		key := strings.Join(keys, ",")
		response, replayed, err = h.Gateway.DecideOnce(r.Context(), owner, key, request)
	} else {
		response, err = h.Gateway.Decide(r.Context(), owner, request)
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	if replayed {
		w.Header().Set(idempotentReplayedHeader, "true")
	}
	writeJSON(w, http.StatusOK, response)
}

type modelsResponse struct {
	Models  []inference.Model `json:"models"`
	Aliases map[string]string `json:"aliases"`
}

// Models lists allowlisted models and the alias table (GET /v1/inference/models).
func (h *Inference) Models(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.owner(w, r); !ok {
		return
	}
	models, err := h.Gateway.Models(r.Context())
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, modelsResponse{Models: models, Aliases: h.Gateway.Aliases()})
}
