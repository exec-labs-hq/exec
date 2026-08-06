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
		_, err = pool.Exec(ctx, `INSERT INTO inference_requests(id,request_id,user_id,thread_id,capability,path,provider,status,input_tokens,total_tokens,total_cost_usd,created_at) VALUES($1,$2,$3,$4,'completion','direct','anthropic','ok',$5,$5,$6,$7)`, uuid.New(), uuid.NewString(), u, threads[i], int64(10+i), "0.25", now)
		if err != nil {
			t.Fatal(err)
		}
	}
	got, err := NewRepository(pool).Summary(ctx, u1, now.Add(-time.Minute), now.Add(time.Minute), "provider", nil)
	if err != nil {
		t.Fatal(err)
	}
	if got.Totals.Requests != 1 || got.Totals.InputTokens != 10 || got.Totals.TotalCostUSD != "0.25000000" || len(got.Groups) != 1 {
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
	var storedUser string
	if err := pool.QueryRow(ctx, `SELECT count(*),min(user_id) FROM inference_requests WHERE request_id=$1`, event.RequestID).Scan(&count, &storedUser); err != nil {
		t.Fatal(err)
	}
	if count != 1 || storedUser != userID {
		t.Fatalf("stored count=%d user=%q", count, storedUser)
	}
}
