package usage

import (
	"context"
	"os"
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
	u1, u2 := uuid.New(), uuid.New()
	now := time.Now().UTC()
	for _, u := range []uuid.UUID{u1, u2} {
		_, err = pool.Exec(ctx, `INSERT INTO users(id,email,email_verified,status,created_at,updated_at) VALUES($1,$2,true,'active',$3,$3)`, u, uuid.NewString()+"@example.com", now)
		if err != nil {
			t.Fatal(err)
		}
		defer pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, u)
	}
	threads := []uuid.UUID{uuid.New(), uuid.New()}
	for i, u := range []uuid.UUID{u1, u2} {
		_, err = pool.Exec(ctx, `INSERT INTO inference_requests(id,request_id,user_id,thread_id,capability,path,provider,status,input_tokens,total_tokens,total_cost_usd,created_at) VALUES($1,$2,$3,$4,'completion','bifrost','anthropic','ok',$5,$5,$6,$7)`, uuid.New(), uuid.NewString(), u, threads[i], int64(10+i), "0.25", now)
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
