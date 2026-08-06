package handlers

import (
	"bytes"
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/exec/api/internal/users"
	svix "github.com/svix/svix-webhooks/go"
)

func TestVerifyClerkWebhook(t *testing.T) {
	t.Parallel()
	now := time.Now()
	body := []byte(`{"type":"user.updated","data":{"id":"user_test123"}}`)
	key := []byte("test webhook key")
	secret := "whsec_" + base64.StdEncoding.EncodeToString(key)
	id := "msg_test"
	verifier, err := svix.NewWebhook(secret)
	if err != nil {
		t.Fatal(err)
	}
	signature, err := verifier.Sign(id, now, body)
	if err != nil {
		t.Fatal(err)
	}

	header := http.Header{}
	header.Set("svix-id", id)
	header.Set("svix-timestamp", strconv.FormatInt(now.Unix(), 10))
	header.Set("svix-signature", signature)
	if !verifyClerkWebhook(body, header, secret) {
		t.Fatal("valid Clerk webhook signature rejected")
	}
	if verifyClerkWebhook([]byte("tampered"), header, secret) {
		t.Fatal("tampered Clerk webhook accepted")
	}
	stale := now.Add(-6 * time.Minute)
	staleSignature, err := verifier.Sign(id, stale, body)
	if err != nil {
		t.Fatal(err)
	}
	header.Set("svix-timestamp", strconv.FormatInt(stale.Unix(), 10))
	header.Set("svix-signature", staleSignature)
	if verifyClerkWebhook(body, header, secret) {
		t.Fatal("stale Clerk webhook accepted")
	}
}

func TestClerkUserUsesPrimaryVerifiedEmail(t *testing.T) {
	t.Parallel()
	source := clerkWebhookUser{ID: "user_test123", FirstName: "Ada", LastName: "Lovelace", PrimaryEmailAddressID: "email_primary"}
	source.EmailAddresses = append(source.EmailAddresses, struct {
		ID           string `json:"id"`
		EmailAddress string `json:"email_address"`
		Verification *struct {
			Status string `json:"status"`
		} `json:"verification"`
	}{ID: "email_primary", EmailAddress: "Ada@Example.com", Verification: &struct {
		Status string `json:"status"`
	}{Status: "verified"}})
	user := clerkUser(source)
	if user.Email != "ada@example.com" || !user.EmailVerified || user.DisplayName != "Ada Lovelace" {
		t.Fatalf("user mirror = %#v", user)
	}
}

type recordingClerkUsers struct {
	deliveries map[string]struct{}
	mutations  []clerkMutation
}

type clerkMutation struct {
	eventType, deletedID string
	user                 *users.User
}

func (r *recordingClerkUsers) ApplyWebhook(_ context.Context, svixID, eventType string, user *users.User, deletedID string) error {
	if r.deliveries == nil {
		r.deliveries = make(map[string]struct{})
	}
	if _, exists := r.deliveries[svixID]; exists {
		return nil
	}
	r.deliveries[svixID] = struct{}{}
	r.mutations = append(r.mutations, clerkMutation{eventType: eventType, user: user, deletedID: deletedID})
	return nil
}

func TestClerkWebhookHandleVerifiesBeforeMutation(t *testing.T) {
	t.Parallel()
	secret := webhookSecret()
	repository := &recordingClerkUsers{}
	handler := &ClerkWebhook{Users: repository, SigningSecret: secret}
	body := []byte(`{"type":"user.created","data":{"id":"user_test123","first_name":"Ada","email_addresses":[{"id":"email_1","email_address":"Ada@Example.com","verification":{"status":"verified"}}],"primary_email_address_id":"email_1"}}`)

	for _, test := range []struct {
		name       string
		body       []byte
		signed     bool
		wantStatus int
	}{
		{name: "unsigned", body: body, wantStatus: http.StatusBadRequest},
		{name: "forged", body: append(append([]byte{}, body...), ' '), signed: true, wantStatus: http.StatusBadRequest},
		{name: "oversized", body: bytes.Repeat([]byte("x"), maxClerkWebhookBytes+1), wantStatus: http.StatusRequestEntityTooLarge},
	} {
		t.Run(test.name, func(t *testing.T) {
			requestBody := test.body
			request := httptest.NewRequest(http.MethodPost, "/v1/webhooks/clerk", bytes.NewReader(requestBody))
			if test.signed {
				signWebhook(t, request, secret, "msg_forged", body)
			}
			recorder := httptest.NewRecorder()
			handler.Handle(recorder, request)
			if recorder.Code != test.wantStatus {
				t.Fatalf("status = %d, want %d", recorder.Code, test.wantStatus)
			}
		})
	}
	if len(repository.mutations) != 0 {
		t.Fatalf("unverified requests wrote %d mutations", len(repository.mutations))
	}
}

func TestClerkWebhookHandleAppliesLifecycleAndReplayIdempotently(t *testing.T) {
	t.Parallel()
	secret := webhookSecret()
	repository := &recordingClerkUsers{}
	handler := &ClerkWebhook{Users: repository, SigningSecret: secret}

	created := []byte(`{"type":"user.created","data":{"id":"user_test123","first_name":"Ada","email_addresses":[{"id":"email_1","email_address":"Ada@Example.com","verification":{"status":"verified"}}],"primary_email_address_id":"email_1"}}`)
	serveSignedWebhook(t, handler, secret, "msg_created", created, http.StatusNoContent)
	serveSignedWebhook(t, handler, secret, "msg_created", created, http.StatusNoContent)
	deleted := []byte(`{"type":"user.deleted","data":{"id":"user_test123"}}`)
	serveSignedWebhook(t, handler, secret, "msg_deleted", deleted, http.StatusNoContent)

	if len(repository.mutations) != 2 {
		t.Fatalf("mutations = %d, want create plus delete", len(repository.mutations))
	}
	if repository.mutations[0].user == nil || repository.mutations[0].user.Email != "ada@example.com" {
		t.Fatalf("created user = %#v", repository.mutations[0].user)
	}
	if repository.mutations[1].eventType != "user.deleted" || repository.mutations[1].deletedID != "user_test123" {
		t.Fatalf("delete mutation = %#v", repository.mutations[1])
	}
}

func serveSignedWebhook(t *testing.T, handler *ClerkWebhook, secret, id string, body []byte, wantStatus int) {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, "/v1/webhooks/clerk", bytes.NewReader(body))
	signWebhook(t, request, secret, id, body)
	recorder := httptest.NewRecorder()
	handler.Handle(recorder, request)
	if recorder.Code != wantStatus {
		t.Fatalf("status = %d, want %d; body=%s", recorder.Code, wantStatus, recorder.Body.String())
	}
}

func webhookSecret() string {
	return "whsec_" + base64.StdEncoding.EncodeToString([]byte("test webhook key"))
}

func signWebhook(t *testing.T, request *http.Request, secret, id string, signedBody []byte) {
	t.Helper()
	verifier, err := svix.NewWebhook(secret)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	signature, err := verifier.Sign(id, now, signedBody)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("svix-id", id)
	request.Header.Set("svix-timestamp", strconv.FormatInt(now.Unix(), 10))
	request.Header.Set("svix-signature", signature)
}
