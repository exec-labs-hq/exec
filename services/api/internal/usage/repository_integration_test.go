package usage

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestSummaryIsScopedToUser(t *testing.T) {
	url := os.Getenv("EXEC_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	u1 := "user_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	u2 := "user_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	now := time.Now().UTC()
	for _, u := range []string{u1, u2} {
		_, err = pool.Exec(ctx, `INSERT INTO users(id,email,email_verified,created_at,updated_at) VALUES($1,$2,true,$3,$3)`, u, uuid.NewString()+"@example.com", now)
		if err != nil {
			t.Fatal(err)
		}
		defer pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, u)
	}
	threads := []uuid.UUID{uuid.New(), uuid.New()}
	for i, u := range []string{u1, u2} {
		id := uuid.New()
		_, err = pool.Exec(ctx, `INSERT INTO inference_requests(id,user_id,thread_id,capability,provider,status,cost_state,cost_usd,created_at)
			VALUES($1,$2,$3,'completion','anthropic','ok','reported',$4,$5)`, id, u, threads[i], "0.25", now)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, `INSERT INTO inference_usage(request_id,meter,unit,quantity) VALUES($1,'input_tokens','token',$2)`,
			id, int64(10+i)); err != nil {
			t.Fatal(err)
		}
	}
	got, err := NewRepository(pool).Summary(ctx, u1, now.Add(-time.Minute), now.Add(time.Minute), "provider", nil)
	if err != nil {
		t.Fatal(err)
	}
	if got.Totals.Requests != 1 || got.Totals.InputTokens != 10 || got.Totals.TotalCostUSD != "0.25" || len(got.Groups) != 1 {
		t.Fatalf("summary=%#v", got)
	}
	filtered, err := NewRepository(pool).Summary(ctx, u1, now.Add(-time.Minute), now.Add(time.Minute), "", &threads[0])
	if err != nil {
		t.Fatal(err)
	}
	if filtered.Totals.Requests != 1 || filtered.ThreadID == nil || *filtered.ThreadID != threads[0] {
		t.Fatalf("filtered=%#v", filtered)
	}
	filteredOut, err := NewRepository(pool).Summary(ctx, u1, now.Add(-time.Minute), now.Add(time.Minute), "", &threads[1])
	if err != nil {
		t.Fatal(err)
	}
	if filteredOut.Totals.Requests != 0 {
		t.Fatalf("filteredOut=%#v", filteredOut)
	}
}

func TestRecordRealtimeIsIdempotentAndUserScoped(t *testing.T) {
	url := os.Getenv("EXEC_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	userID := "user_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err := pool.Exec(ctx, `INSERT INTO users(id) VALUES($1)`, userID); err != nil {
		t.Fatal(err)
	}
	defer pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, userID)
	event := RealtimeEvent{
		RequestID: "response_" + uuid.NewString(), Provider: "openai",
		ModelRequested: "gpt-realtime", ModelResolved: "gpt-realtime",
		InputTokens: 10, OutputTokens: 20, AudioInputTokens: 4,
		AudioOutputTokens: 8, TotalTokens: 30, TotalCostUSD: "0", CreatedAt: time.Now().UnixMilli(),
	}
	repository := NewRepository(pool)
	if err := repository.RecordRealtime(ctx, userID, []RealtimeEvent{event}); err != nil {
		t.Fatal(err)
	}
	if err := repository.RecordRealtime(ctx, userID, []RealtimeEvent{event}); err != nil {
		t.Fatal(err)
	}
	var count int
	var storedUser, requestID, costState string
	if err := pool.QueryRow(ctx, `SELECT count(*),min(user_id),min(id::text),min(cost_state) FROM inference_requests
		WHERE provider='openai' AND provider_request_id=$1`, event.RequestID).Scan(&count, &storedUser, &requestID, &costState); err != nil {
		t.Fatal(err)
	}
	// The desktop cannot see realtime cost; its placeholder "0" is not a charge.
	if count != 1 || storedUser != userID || costState != "unknown" {
		t.Fatalf("stored count=%d user=%q cost_state=%q", count, storedUser, costState)
	}
	var lines string
	if err := pool.QueryRow(ctx, `SELECT string_agg(meter||'='||quantity, ' ' ORDER BY meter) FROM inference_usage
		WHERE request_id=$1`, requestID).Scan(&lines); err != nil {
		t.Fatal(err)
	}
	if want := "input_audio_tokens=4 input_tokens=10 output_audio_tokens=8 output_tokens=20"; lines != want {
		t.Fatalf("realtime meters = %q, want %q (replay must not duplicate them)", lines, want)
	}
}

func TestRealtimeDeduplicationDoesNotCrossUsers(t *testing.T) {
	ctx, pool, firstUser, _ := ledgerFixture(t)
	secondUser := "user_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err := pool.Exec(ctx, `INSERT INTO users(id) VALUES($1)`, secondUser); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, secondUser) })

	event := RealtimeEvent{
		RequestID: "response_" + uuid.NewString(), Provider: "openai",
		ModelRequested: "gpt-realtime", ModelResolved: "gpt-realtime",
		InputTokens: 7, TotalCostUSD: "0", CreatedAt: time.Now().UnixMilli(),
	}
	repository := NewRepository(pool)
	for _, userID := range []string{firstUser, secondUser} {
		if err := repository.RecordRealtime(ctx, userID, []RealtimeEvent{event}); err != nil {
			t.Fatal(err)
		}
	}
	var owners int
	if err := pool.QueryRow(ctx, `SELECT count(DISTINCT user_id) FROM inference_requests
		WHERE provider=$1 AND provider_request_id=$2`, event.Provider, event.RequestID).Scan(&owners); err != nil {
		t.Fatal(err)
	}
	if owners != 2 {
		t.Fatalf("one user's request ID suppressed another user's usage: got %d owners, want 2", owners)
	}
}
