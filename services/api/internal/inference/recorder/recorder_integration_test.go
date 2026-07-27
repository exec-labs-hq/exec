package recorder

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/exec/api/internal/inference"
)

func TestRecorderInsertsAndReconcilesBifrostCost(t *testing.T) {
	dbURL := os.Getenv("EXEC_TEST_DATABASE_URL")
	if dbURL == "" {
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	userID, sessionID := uuid.New(), uuid.New()
	now := time.Now().UTC()
	_, err = pool.Exec(ctx, `INSERT INTO users(id,email,email_verified,status,created_at,updated_at) VALUES($1,$2,true,'active',$3,$3)`, userID, uuid.NewString()+"@example.com", now)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, userID)
	_, err = pool.Exec(ctx, `INSERT INTO auth_sessions(id,user_id,refresh_token_hash,device_id,device_name,refresh_expires_at,absolute_expires_at,last_used_at,created_at,updated_at) VALUES($1,$2,$3,'test','test',$4,$5,$6,$6,$6)`, sessionID, userID, make([]byte, 32), now.Add(time.Hour), now.Add(2*time.Hour), now)
	if err != nil {
		t.Fatal(err)
	}

	requestID := "exec-" + uuid.NewString()
	bifrostLogID := "bifrost-" + uuid.NewString()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, bifrostLogID) {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"cost":0.000029,"provider":"anthropic","model":"claude","latency":12,"token_usage":{"prompt_tokens":9,"completion_tokens":4,"total_tokens":13}}`)
	}))
	defer server.Close()
	client, _ := inference.NewClient(server.URL, server.Client())
	rec := New(pool, client, nil, 8, 1)
	rec.Record(inference.UsageRecord{ID: uuid.New(), RequestID: requestID, BifrostRequestID: bifrostLogID, UserID: userID, SessionID: sessionID, Capability: "completion", Path: "bifrost", Provider: "anthropic", ModelRequested: "claude", Status: "ok", CostSource: "bifrost", CostAccuracy: "unknown", CostStatus: "pending", AudioChannels: 1, CreatedAt: now})
	closeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := rec.Close(closeCtx); err != nil {
		t.Fatal(err)
	}
	var cost, status string
	var tokens int64
	if err = pool.QueryRow(ctx, `SELECT total_cost_usd::text,cost_status,total_tokens FROM inference_requests WHERE request_id=$1`, requestID).Scan(&cost, &status, &tokens); err != nil {
		t.Fatal(err)
	}
	if cost != "0.00002900" || status != "final" || tokens != 13 {
		t.Fatalf("cost=%s status=%s tokens=%d", cost, status, tokens)
	}
}
