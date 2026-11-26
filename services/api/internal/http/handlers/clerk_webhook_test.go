package handlers

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/exec/api/internal/clerkwebhooks"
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

// recordingProcessor stands in for the transactional dispatcher and reproduces
// its delivery-deduplication contract.
type recordingProcessor struct {
	deliveries map[string]struct{}
	events     []recordedEvent
	err        error
}

type recordedEvent struct {
	eventType string
	data      string
}

func (p *recordingProcessor) Process(_ context.Context, svixID, eventType string, data json.RawMessage) error {
	if p.err != nil {
		return p.err
	}
	if p.deliveries == nil {
		p.deliveries = make(map[string]struct{})
	}
	if _, exists := p.deliveries[svixID]; exists {
		return nil
	}
	p.deliveries[svixID] = struct{}{}
	p.events = append(p.events, recordedEvent{eventType: eventType, data: string(data)})
	return nil
}

func TestClerkWebhookHandleVerifiesBeforeMutation(t *testing.T) {
	t.Parallel()
	secret := webhookSecret()
	processor := &recordingProcessor{}
	handler := &ClerkWebhook{Events: processor, SigningSecret: secret}
	body := []byte(`{"type":"user.created","data":{"id":"user_test123"}}`)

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
			request := httptest.NewRequest(http.MethodPost, "/v1/webhooks/clerk", bytes.NewReader(test.body))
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
	if len(processor.events) != 0 {
		t.Fatalf("unverified requests dispatched %d events", len(processor.events))
	}
}

func TestClerkWebhookHandleDispatchesEveryVerifiedFamilyAndReplaysSafely(t *testing.T) {
	t.Parallel()
	secret := webhookSecret()
	processor := &recordingProcessor{}
	handler := &ClerkWebhook{Events: processor, SigningSecret: secret}

	created := []byte(`{"type":"user.created","data":{"id":"user_test123"}}`)
	serveSignedWebhook(t, handler, secret, "msg_created", created, http.StatusNoContent)
	serveSignedWebhook(t, handler, secret, "msg_created", created, http.StatusNoContent)
	membership := []byte(`{"type":"organizationMembership.created","data":{"id":"orgmem_1"}}`)
	serveSignedWebhook(t, handler, secret, "msg_membership", membership, http.StatusNoContent)

	if len(processor.events) != 2 {
		t.Fatalf("events = %#v, want user plus membership", processor.events)
	}
	if processor.events[0].eventType != "user.created" || processor.events[0].data != `{"id":"user_test123"}` {
		t.Fatalf("user event = %#v", processor.events[0])
	}
	if processor.events[1].eventType != "organizationMembership.created" {
		t.Fatalf("membership event = %#v", processor.events[1])
	}
}

func TestClerkWebhookHandleMapsProcessorFailuresToRedeliverableStatuses(t *testing.T) {
	t.Parallel()
	secret := webhookSecret()
	body := []byte(`{"type":"user.created","data":{"id":"user_test123"}}`)
	for _, test := range []struct {
		name       string
		err        error
		wantStatus int
	}{
		{name: "invalid payload is not redelivered", err: clerkwebhooks.ErrInvalidPayload, wantStatus: http.StatusBadRequest},
		{name: "storage failure is redelivered", err: errors.New("database unavailable"), wantStatus: http.StatusInternalServerError},
	} {
		t.Run(test.name, func(t *testing.T) {
			handler := &ClerkWebhook{Events: &recordingProcessor{err: test.err}, SigningSecret: secret}
			serveSignedWebhook(t, handler, secret, "msg_error", body, test.wantStatus)
		})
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

// A redelivered 5xx must leave an operator the cause; the response body
// deliberately carries none.
func TestClerkWebhookHandleLogsProcessorFailureCause(t *testing.T) {
	var output bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&output, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })

	secret := webhookSecret()
	body := []byte(`{"type":"user.created","data":{"id":"user_test123"}}`)
	handler := &ClerkWebhook{Events: &recordingProcessor{err: errors.New("database unavailable")}, SigningSecret: secret}
	serveSignedWebhook(t, handler, secret, "msg_logged", body, http.StatusInternalServerError)

	for _, want := range []string{"clerk webhook processing failed", "user.created", "msg_logged", "database unavailable"} {
		if !strings.Contains(output.String(), want) {
			t.Errorf("log missing %q: %s", want, output.String())
		}
	}
	for _, forbidden := range []string{secret, "test webhook key", "user_test123", "v1,"} {
		if strings.Contains(output.String(), forbidden) {
			t.Fatalf("webhook failure log leaked secret/header/body %q: %s", forbidden, output.String())
		}
	}
}
