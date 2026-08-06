package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/exec/api/internal/users"
	svix "github.com/svix/svix-webhooks/go"
)

const maxClerkWebhookBytes = 256 << 10

type ClerkWebhook struct {
	Users         clerkWebhookRepository
	SigningSecret string
}

type clerkWebhookRepository interface {
	ApplyWebhook(context.Context, string, string, *users.User, string) error
}

type clerkWebhookEnvelope struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

type clerkWebhookUser struct {
	ID                    string `json:"id"`
	FirstName             string `json:"first_name"`
	LastName              string `json:"last_name"`
	Username              string `json:"username"`
	ImageURL              string `json:"image_url"`
	PrimaryEmailAddressID string `json:"primary_email_address_id"`
	EmailAddresses        []struct {
		ID           string `json:"id"`
		EmailAddress string `json:"email_address"`
		Verification *struct {
			Status string `json:"status"`
		} `json:"verification"`
	} `json:"email_addresses"`
}

func (h *ClerkWebhook) Handle(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxClerkWebhookBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, r, http.StatusRequestEntityTooLarge, "webhook_too_large", "Webhook payload is too large.")
			return
		}
		writeError(w, r, http.StatusBadRequest, "invalid_webhook", "Webhook payload could not be read.")
		return
	}
	if !verifyClerkWebhook(body, r.Header, h.SigningSecret) {
		writeError(w, r, http.StatusBadRequest, "invalid_webhook", "Webhook could not be verified.")
		return
	}
	var event clerkWebhookEnvelope
	if json.Unmarshal(body, &event) != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_webhook", "Webhook payload is invalid.")
		return
	}

	switch event.Type {
	case "user.created", "user.updated":
		var source clerkWebhookUser
		if json.Unmarshal(event.Data, &source) != nil || source.ID == "" {
			writeError(w, r, http.StatusBadRequest, "invalid_webhook", "Webhook payload is invalid.")
			return
		}
		user := clerkUser(source)
		if err := h.Users.ApplyWebhook(r.Context(), r.Header.Get("svix-id"), event.Type, &user, ""); err != nil {
			writeError(w, r, http.StatusInternalServerError, "webhook_failed", "Webhook could not be processed.")
			return
		}
	case "user.deleted":
		var deleted struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(event.Data, &deleted) != nil || deleted.ID == "" {
			writeError(w, r, http.StatusBadRequest, "invalid_webhook", "Webhook payload is invalid.")
			return
		}
		if err := h.Users.ApplyWebhook(r.Context(), r.Header.Get("svix-id"), event.Type, nil, deleted.ID); err != nil {
			writeError(w, r, http.StatusInternalServerError, "webhook_failed", "Webhook could not be processed.")
			return
		}
	default:
		// Unhandled event types do not mutate user state and are intentionally
		// not recorded, so a future handler can process a redelivery normally.
	}
	w.WriteHeader(http.StatusNoContent)
}

func clerkUser(source clerkWebhookUser) users.User {
	email := ""
	verified := false
	for _, candidate := range source.EmailAddresses {
		if candidate.ID == source.PrimaryEmailAddressID || (source.PrimaryEmailAddressID == "" && email == "") {
			email = strings.ToLower(strings.TrimSpace(candidate.EmailAddress))
			verified = candidate.Verification != nil && candidate.Verification.Status == "verified"
		}
	}
	displayName := strings.TrimSpace(source.FirstName + " " + source.LastName)
	if displayName == "" {
		displayName = source.Username
	}
	if displayName == "" {
		displayName = email
	}
	return users.User{ID: source.ID, Email: email, EmailVerified: verified, DisplayName: displayName,
		GivenName: source.FirstName, FamilyName: source.LastName, AvatarURL: source.ImageURL}
}

func verifyClerkWebhook(body []byte, header http.Header, signingSecret string) bool {
	verifier, err := svix.NewWebhook(strings.TrimSpace(signingSecret))
	return err == nil && verifier.Verify(body, header) == nil
}
