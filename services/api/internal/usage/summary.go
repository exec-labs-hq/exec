package usage

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/google/uuid"
)

// ErrInvalidQuery indicates a client-supplied usage range or grouping parameter
// is outside the accepted contract.
var ErrInvalidQuery = errors.New("invalid usage query")

// Scope bounds a usage query. Exactly one ownership dimension is required so a
// query can never accidentally read across tenants.
type Scope struct {
	// UserID restricts to one person. Required for the legacy user-only route
	// and for a member reading their own usage.
	UserID string
	// OrganizationID restricts to one organization. Required for every
	// organization-scoped route.
	OrganizationID string
	ThreadID       *uuid.UUID
}

func (s Scope) valid() bool { return s.UserID != "" || s.OrganizationID != "" }

// where renders the ownership predicate and its arguments. Values are always
// bound as parameters; no identifier or value is ever interpolated.
func (s Scope) where(from, to time.Time) (string, []any) {
	arguments := []any{from, to, s.ThreadID}
	clause := "r.created_at >= $1 AND r.created_at < $2 AND ($3::uuid IS NULL OR r.thread_id=$3)"
	if s.OrganizationID != "" {
		arguments = append(arguments, s.OrganizationID)
		clause += " AND r.organization_id=$" + strconv.Itoa(len(arguments))
	}
	if s.UserID != "" {
		arguments = append(arguments, s.UserID)
		clause += " AND r.user_id=$" + strconv.Itoa(len(arguments))
	}
	return clause, arguments
}

// Summary reads the legacy user-scoped ledger.
func (r *Repository) Summary(ctx context.Context, userID string, from, to time.Time, groupBy string, threadID *uuid.UUID) (Summary, error) {
	return r.SummaryFor(ctx, Scope{UserID: userID, ThreadID: threadID}, from, to, groupBy)
}

// SummaryFor aggregates the ledger for one explicit ownership scope.
func (r *Repository) SummaryFor(ctx context.Context, scope Scope, from, to time.Time, groupBy string) (Summary, error) {
	if !scope.valid() {
		return Summary{}, fmt.Errorf("%w: usage scope required", ErrInvalidQuery)
	}
	if !to.After(from) || to.Sub(from) > 366*24*time.Hour {
		return Summary{}, fmt.Errorf("%w: invalid usage range", ErrInvalidQuery)
	}
	expr, ok := groupExpression(groupBy)
	if !ok {
		return Summary{}, fmt.Errorf("%w: invalid group_by", ErrInvalidQuery)
	}
	if r == nil || r.pool == nil {
		return Summary{}, errors.New("usage repository is not configured")
	}
	predicate, arguments := scope.where(from, to)
	out := Summary{From: from, To: to, GroupBy: groupBy, ThreadID: scope.ThreadID, Groups: []Group{}}
	row := r.pool.QueryRow(ctx, `SELECT `+totalsProjection+totalsSource+` WHERE `+predicate, arguments...)
	if err := scanTotals(row, &out.Totals); err != nil {
		return Summary{}, err
	}
	if expr == "" {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `SELECT `+expr+` AS key,`+totalsProjection+totalsSource+
		` WHERE `+predicate+` GROUP BY key ORDER BY key`, arguments...)
	if err != nil {
		return Summary{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var g Group
		if err := rows.Scan(&g.Key, &g.Requests, &g.InputTokens, &g.OutputTokens, &g.ReasoningTokens, &g.CachedReadTokens, &g.CachedWriteTokens, &g.TotalTokens, &g.AudioInputMS, &g.AudioOutputMS, &g.TotalCostUSD, &g.PendingCostRequests); err != nil {
			return Summary{}, err
		}
		out.Groups = append(out.Groups, g)
	}
	return out, rows.Err()
}

// totalsSource pivots each request's meter lines through its primary key, so a
// summary reads only the usage of requests in scope, never the whole table.
const totalsSource = ` FROM inference_requests r LEFT JOIN LATERAL (SELECT ` +
	`sum(quantity) FILTER (WHERE meter='input_tokens') AS input_tokens,` +
	`sum(quantity) FILTER (WHERE meter='output_tokens') AS output_tokens,` +
	`sum(quantity) FILTER (WHERE meter='reasoning_tokens') AS reasoning_tokens,` +
	`sum(quantity) FILTER (WHERE meter='cached_read_tokens') AS cached_read_tokens,` +
	`sum(quantity) FILTER (WHERE meter='cached_write_tokens') AS cached_write_tokens,` +
	`sum(quantity) FILTER (WHERE meter='input_audio_ms') AS input_audio_ms,` +
	`sum(quantity) FILTER (WHERE meter='output_audio_ms') AS output_audio_ms ` +
	`FROM inference_usage WHERE request_id = r.id) u ON true`

// totalsProjection: total tokens are input + output (other token meters are
// subsets of those two), and a request whose charge is unknown counts as pending.
const totalsProjection = `count(*),COALESCE(sum(u.input_tokens),0),COALESCE(sum(u.output_tokens),0),` +
	`COALESCE(sum(u.reasoning_tokens),0),COALESCE(sum(u.cached_read_tokens),0),COALESCE(sum(u.cached_write_tokens),0),` +
	`COALESCE(sum(u.input_tokens),0)+COALESCE(sum(u.output_tokens),0),` +
	`COALESCE(sum(u.input_audio_ms),0),COALESCE(sum(u.output_audio_ms),0),` +
	`trim_scale(COALESCE(sum(r.cost_usd),0))::text,count(*) FILTER (WHERE r.cost_state='unknown')`

type rowScanner interface{ Scan(...any) error }

func scanTotals(row rowScanner, t *Totals) error {
	return row.Scan(&t.Requests, &t.InputTokens, &t.OutputTokens, &t.ReasoningTokens, &t.CachedReadTokens, &t.CachedWriteTokens, &t.TotalTokens, &t.AudioInputMS, &t.AudioOutputMS, &t.TotalCostUSD, &t.PendingCostRequests)
}
func groupExpression(v string) (string, bool) {
	switch v {
	case "":
		return "", true
	case "day":
		return `to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD')`, true
	case "provider":
		return "r.provider", true
	case "model":
		return "COALESCE(NULLIF(r.model_resolved,''),r.model_requested)", true
	case "capability":
		return "r.capability", true
	case "thread":
		return "COALESCE(r.thread_id::text,'')", true
	default:
		return "", false
	}
}
