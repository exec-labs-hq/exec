// Package handlers contains HTTP endpoint handlers for the Vox API scaffold.
package handlers

import (
	"encoding/json"
	"net/http"
)

type helloResponse struct {
	Message string `json:"message"`
}

func Hello(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(helloResponse{Message: "hi"})
}
