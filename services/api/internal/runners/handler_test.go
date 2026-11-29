package runners_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	apihttp "github.com/exec/api/internal/http"
	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/http/requestctx"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
	"github.com/exec/api/internal/media"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/observability"
	"github.com/exec/api/internal/runners"
)

type httpFixture struct {
	t                                    *testing.T
	router                               http.Handler
	store                                *memoryStore
	metrics                              *metrics.Registry
	scopeUser, scopeOrg, obsUser, obsOrg atomic.Value
}

func newHTTPFixture(t *testing.T, logger *slog.Logger) *httpFixture {
	t.Helper()
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	now := time.Date(2026, 11, 28, 13, 0, 0, 0, time.UTC)
	store := newMemoryStore()
	regMetrics := metrics.New(logger)
	svc := runners.NewService(store, logger, runners.WithClock(func() time.Time { return now }))
	f := &httpFixture{t: t, store: store, metrics: regMetrics}
	provider := &inferencetest.Provider{ModelsFunc: func(ctx context.Context) ([]inference.Model, error) {
		u, o := requestctx.ScopeFrom(ctx)
		ou, oo := observability.ScopeFrom(ctx)
		f.scopeUser.Store(u)
		f.scopeOrg.Store(o)
		f.obsUser.Store(ou)
		f.obsOrg.Store(oo)
		return []inference.Model{}, nil
	}}
	imgs := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	}}
	reg, err := inference.NewRegistry(inference.Provider{Name: "openrouter", Chat: provider, Decide: provider, Catalog: provider, Images: imgs, ImageCatalog: imgs})
	if err != nil {
		t.Fatal(err)
	}
	gw, err := inference.NewGateway(inference.GatewayConfig{
		Registry: reg, Ledger: &inferencetest.Ledger{}, Idempotency: &inferencetest.IdempotencyStore{},
		Logger: logger, Policy: inference.Policy{DefaultProvider: "openrouter", Allowed: []string{"openrouter:*"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gw.Stop)

	clerkAuth := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			users := map[string][2]string{"Bearer clerk-owner1": {"user_owner1", "org_team1"}, "Bearer clerk-other2": {"user_other2", "org_other2"}}
			pair, ok := users[r.Header.Get("Authorization")]
			if !ok {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			auth := authmw.AuthContext{UserID: pair[0], ActiveOrganizationID: pair[1]}
			next.ServeHTTP(w, r.WithContext(observability.WithScope(authmw.WithAuth(r.Context(), auth), pair[0], pair[1])))
		})
	}
	f.router = apihttp.NewRouter(apihttp.Dependencies{
		Authenticate:          clerkAuth,
		AuthenticateInference: runners.AuthenticateInferenceOrClerk(clerkAuth, svc),
		Runners:               runners.NewHandler(svc, regMetrics),
		Inference:             &handlers.Inference{Gateway: gw, Logger: logger},
		Media:                 &media.Handler{Service: &media.Service{Gateway: gw}},
		Metrics:               regMetrics,
	})
	return f
}

func (f *httpFixture) do(method, path, bearer string, body any) *httptest.ResponseRecorder {
	f.t.Helper()
	var reader io.Reader
	if body != nil {
		if raw, ok := body.(string); ok {
			reader = strings.NewReader(raw)
		} else if b, err := json.Marshal(body); err == nil {
			reader = bytes.NewReader(b)
		} else {
			f.t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	rec := httptest.NewRecorder()
	f.router.ServeHTTP(rec, req)
	return rec
}

func decodeAs[T any](t *testing.T, rec *httptest.ResponseRecorder, wantStatus int) T {
	t.Helper()
	if rec.Code != wantStatus {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, wantStatus, rec.Body.String())
	}
	var out T
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	return out
}

func TestRouterEndpointsAuthIsolationForeign404AndRevoke(t *testing.T) {
	f := newHTTPFixture(t, nil)
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	pubB64 := base64.RawURLEncoding.EncodeToString(pub)

	if rec := f.do("POST", "/v1/hosts/enrollments", "clerk-owner1", strings.Repeat("x", 9000)); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized status = %d, want 413", rec.Code)
	}
	enr := decodeAs[runners.CreateEnrollmentResponse](t, f.do("POST", "/v1/hosts/enrollments", "clerk-owner1", runners.CreateEnrollmentRequest{
		HostID: "host_alpha", RunnerInstanceID: "inst_alpha", PublicKey: pubB64, BootstrapChallenge: "boot_secret_123",
	}), http.StatusCreated)
	ch := decodeAs[runners.CreateChallengeResponse](t, f.do("POST", "/v1/runner/challenges", "", runners.CreateChallengeRequest{
		EnrollmentID: enr.EnrollmentID, RunnerInstanceID: "inst_alpha", Purpose: runners.PurposeClaim,
	}), http.StatusOK)
	sig := base64.RawURLEncoding.EncodeToString(ed25519.Sign(priv, []byte(ch.SigningPayload)))
	lease := decodeAs[runners.LeaseResponse](t, f.do("POST", "/v1/runner/claim", "", runners.ClaimRequest{
		EnrollmentID: enr.EnrollmentID, RunnerInstanceID: "inst_alpha", ClaimCode: enr.ClaimCode, ChallengeID: ch.ChallengeID, Signature: sig,
	}), http.StatusOK)

	listRec := f.do("GET", "/v1/hosts/enrollments", "clerk-owner1", nil)
	if listRec.Code != http.StatusOK || strings.Contains(listRec.Body.String(), enr.ClaimCode) || strings.Contains(listRec.Body.String(), lease.LeaseToken) {
		t.Fatalf("list leaked secrets or failed: %d %s", listRec.Code, listRec.Body.String())
	}
	status := decodeAs[runners.StatusResponse](t, f.do("GET", "/v1/runner/status", lease.LeaseToken, nil), http.StatusOK)
	if !status.Active || status.UserID != "user_owner1" || status.OrganizationID == nil || *status.OrganizationID != "org_team1" {
		t.Fatalf("status = %+v", status)
	}
	for _, call := range [][2]string{{"/v1/inference/models", lease.LeaseToken}, {"/v1/media/models", lease.LeaseToken}, {"/v1/inference/models", "clerk-owner1"}} {
		if rec := f.do("GET", call[0], call[1], nil); rec.Code != http.StatusOK {
			t.Fatalf("GET %s with %s = %d", call[0], call[1], rec.Code)
		}
	}
	if f.scopeUser.Load() != "user_owner1" || f.scopeOrg.Load() != "org_team1" || f.obsUser.Load() != "user_owner1" || f.obsOrg.Load() != "org_team1" {
		t.Fatalf("scope mismatch: req=(%v,%v) obs=(%v,%v)", f.scopeUser.Load(), f.scopeOrg.Load(), f.obsUser.Load(), f.obsOrg.Load())
	}
	for _, ownerReq := range [][2]string{{"GET", "/v1/hosts/enrollments"}, {"POST", "/v1/hosts/enrollments"}, {"POST", "/v1/hosts/enrollments/" + enr.EnrollmentID + "/revoke"}} {
		if rec := f.do(ownerReq[0], ownerReq[1], lease.LeaseToken, map[string]any{}); rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s accepted exec_rl_* token: status=%d", ownerReq[0], ownerReq[1], rec.Code)
		}
	}
	if rec := f.do("POST", "/v1/hosts/enrollments/"+enr.EnrollmentID+"/revoke", "clerk-other2", map[string]string{"reason": "foreign"}); rec.Code != http.StatusNotFound {
		t.Fatalf("foreign revoke status = %d, want 404", rec.Code)
	}
	renewCh := decodeAs[runners.CreateChallengeResponse](t, f.do("POST", "/v1/runner/challenges", "", runners.CreateChallengeRequest{
		EnrollmentID: enr.EnrollmentID, RunnerInstanceID: "inst_alpha", Purpose: runners.PurposeRenew,
	}), http.StatusOK)

	rev1 := f.do("POST", "/v1/hosts/enrollments/"+enr.EnrollmentID+"/revoke", "clerk-owner1", map[string]string{"reason": "decommissioned"})
	rev2 := f.do("POST", "/v1/hosts/enrollments/"+enr.EnrollmentID+"/revoke", "clerk-owner1", nil)
	if rev1.Code != http.StatusOK || rev2.Code != http.StatusOK || rev1.Body.String() != rev2.Body.String() {
		t.Fatalf("revoke idempotency failed: %d %s vs %d %s", rev1.Code, rev1.Body.String(), rev2.Code, rev2.Body.String())
	}
	for _, path := range []string{"/v1/runner/status", "/v1/inference/models", "/v1/media/models"} {
		if rec := f.do("GET", path, lease.LeaseToken, nil); rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s after revoke = %d, want 401", path, rec.Code)
		}
	}
	renewSig := base64.RawURLEncoding.EncodeToString(ed25519.Sign(priv, []byte(renewCh.SigningPayload)))
	assertRevoked := func(rec *httptest.ResponseRecorder) {
		t.Helper()
		body := decodeAs[struct {
			Error struct{ Code string }
		}](t, rec, http.StatusForbidden)
		if body.Error.Code != "runner_revoked" {
			t.Fatalf("revocation code = %q, want runner_revoked", body.Error.Code)
		}
	}
	assertRevoked(f.do("POST", "/v1/runner/renew", "", runners.RenewRequest{
		EnrollmentID: enr.EnrollmentID, RunnerInstanceID: "inst_alpha", ChallengeID: renewCh.ChallengeID, Signature: renewSig,
	}))
	assertRevoked(f.do("POST", "/v1/runner/challenges", "", runners.CreateChallengeRequest{
		EnrollmentID: enr.EnrollmentID, RunnerInstanceID: "inst_alpha", Purpose: runners.PurposeRenew,
	}))
	mRec := httptest.NewRecorder()
	f.metrics.Handler().ServeHTTP(mRec, httptest.NewRequest("GET", "/metrics", nil))
	scraped := mRec.Body.String()
	for _, want := range []string{
		`exec_api_runner_enrollments_total{action="enroll",outcome="invalid"} 1`,
		`exec_api_runner_enrollments_total{action="enroll",outcome="ok"} 1`,
		`exec_api_runner_enrollments_total{action="claim",outcome="ok"} 1`,
		`exec_api_runner_enrollments_total{action="revoke",outcome="ok"} 2`,
		`exec_api_runner_enrollments_total{action="renew",outcome="revoked"} 1`,
	} {
		if !strings.Contains(scraped, want+"\n") || strings.Contains(scraped, "exec_metrics_rejected_total") {
			t.Fatalf("metrics mismatch for %q:\n%s", want, scraped)
		}
	}
}

func TestSlogSecretAbsenceAcrossSuccessAndFailurePaths(t *testing.T) {
	var logBuf bytes.Buffer
	prev := slog.Default()
	logger := slog.New(slog.NewTextHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	slog.SetDefault(logger)
	t.Cleanup(func() { slog.SetDefault(prev) })

	f := newHTTPFixture(t, logger)
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	pubB64 := base64.RawURLEncoding.EncodeToString(pub)
	bootstrapSecret := "boot_super_secret_token_999"

	enr := decodeAs[runners.CreateEnrollmentResponse](t, f.do("POST", "/v1/hosts/enrollments", "clerk-owner1", runners.CreateEnrollmentRequest{
		HostID: "host_log", RunnerInstanceID: "inst_log", PublicKey: pubB64, BootstrapChallenge: bootstrapSecret,
	}), http.StatusCreated)
	ch := decodeAs[runners.CreateChallengeResponse](t, f.do("POST", "/v1/runner/challenges", "", runners.CreateChallengeRequest{
		EnrollmentID: enr.EnrollmentID, RunnerInstanceID: "inst_log", Purpose: runners.PurposeClaim,
	}), http.StatusOK)
	sig := base64.RawURLEncoding.EncodeToString(ed25519.Sign(priv, []byte(ch.SigningPayload)))
	_ = f.do("POST", "/v1/runner/claim", "", runners.ClaimRequest{
		EnrollmentID: enr.ClaimCode, RunnerInstanceID: "inst_log", ClaimCode: enr.ClaimCode, ChallengeID: ch.ChallengeID, Signature: sig,
	})
	lease := decodeAs[runners.LeaseResponse](t, f.do("POST", "/v1/runner/claim", "", runners.ClaimRequest{
		EnrollmentID: enr.EnrollmentID, RunnerInstanceID: "inst_log", ClaimCode: enr.ClaimCode, ChallengeID: ch.ChallengeID, Signature: sig,
	}), http.StatusOK)
	_ = f.do("GET", "/v1/hosts/enrollments", lease.LeaseToken, nil)
	_ = f.do("GET", "/v1/inference/models", "exec_rl_forged_secret_token", nil)
	f.store.mu.Lock()
	f.store.failErr = errors.New("db down")
	f.store.mu.Unlock()
	_ = f.do("GET", "/v1/inference/models", lease.LeaseToken, nil)

	logs := logBuf.String()
	for _, mustHave := range []string{"runner enrollment created", "runner enrollment claimed", "runner lease rejected", "runner lease verification failed"} {
		if !strings.Contains(logs, mustHave) {
			t.Fatalf("expected log %q missing from: %s", mustHave, logs)
		}
	}
	for _, secret := range []string{enr.ClaimCode, lease.LeaseToken, bootstrapSecret, pubB64, sig, ch.Nonce, "exec_rl_forged_secret_token"} {
		if secret != "" && strings.Contains(logs, secret) {
			t.Fatalf("log leaked secret %q in: %s", secret, logs)
		}
	}
}
