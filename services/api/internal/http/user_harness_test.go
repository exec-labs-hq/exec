package http

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/orchestration"
	"github.com/jackc/pgx/v5/pgxpool"
)

var sequence atomic.Int64

func suffix() string {
	return strconv.FormatInt(time.Now().UnixNano(), 36) + strconv.FormatInt(sequence.Add(1), 36)
}

// userHarness builds the real router over a real database, so route wiring and
// per-user ownership are exercised exactly as production mounts them.
type userHarness struct {
	router http.Handler
	pool   *pgxpool.Pool
	actor  authmw.AuthContext
}

func orchestrationHarness(t *testing.T) *userHarness {
	t.Helper()
	databaseURL := os.Getenv("EXEC_TEST_DATABASE_URL")
	if databaseURL == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("EXEC_TEST_DATABASE_URL must be set in CI")
		}
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	pool, err := pgxpool.New(context.Background(), databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	h := &userHarness{pool: pool, actor: authmw.AuthContext{UserID: "user_h" + suffix()}}
	h.addUser(t, h.actor.UserID)
	h.router = NewRouter(Dependencies{
		Authenticate: func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				next.ServeHTTP(w, r.WithContext(authmw.WithAuth(r.Context(), h.actor)))
			})
		},
		Orchestration: &handlers.Orchestration{Service: orchestration.NewService(orchestration.NewRepository(pool))},
	})
	return h
}

// addUser creates a user row and removes it, with everything it owns, afterwards.
func (h *userHarness) addUser(t *testing.T, userID string) {
	t.Helper()
	if _, err := h.pool.Exec(context.Background(), `INSERT INTO users(id) VALUES($1)`, userID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = h.pool.Exec(context.Background(), `DELETE FROM users WHERE id=$1`, userID) })
}

// switchUser makes later requests come from a different signed-in person.
func (h *userHarness) switchUser(t *testing.T) {
	t.Helper()
	h.actor = authmw.AuthContext{UserID: "user_o" + suffix()}
	h.addUser(t, h.actor.UserID)
}

func (h *userHarness) do(t *testing.T, method, path string, body any) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	var reader *bytes.Reader
	if body == nil {
		reader = bytes.NewReader(nil)
	} else {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(encoded)
	}
	request := httptest.NewRequest(method, path, reader)
	request.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	h.router.ServeHTTP(recorder, request)
	decoded := map[string]any{}
	if recorder.Body.Len() > 0 {
		_ = json.Unmarshal(recorder.Body.Bytes(), &decoded)
	}
	return recorder, decoded
}

func TestOrganizationRoutesAreNotMounted(t *testing.T) {
	router := NewRouter(Dependencies{
		Authenticate:  testAuthentication,
		Orchestration: &handlers.Orchestration{},
		Usage:         &handlers.Usage{},
	})
	for _, path := range []string{
		"/v1/organizations", "/v1/organizations/bootstrap",
		"/v1/organizations/org_test/orchestration/roles",
		"/v1/organizations/org_test/usage", "/v1/organizations/org_test/usage/events",
		"/v1/organization-mutations/op_1",
	} {
		for _, method := range []string{http.MethodGet, http.MethodPost} {
			req := httptest.NewRequest(method, path, nil)
			authorizeTestRequest(req)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if rec.Code != http.StatusNotFound {
				t.Fatalf("%s %s status=%d, want 404", method, path, rec.Code)
			}
		}
	}
}
