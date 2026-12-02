package orchestration

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func TestBuiltinRoleRoutesAcceptAllEightGeneralPurposeRoles(t *testing.T) {
	candidates := []RoleCandidateInput{{InterfaceMode: "managed", HarnessID: "codex"}}
	roles := []string{
		"builtin_planner", "builtin_implementer", "builtin_reviewer", "builtin_investigator",
		"builtin_writer", "builtin_analyst", "builtin_designer", "builtin_verifier",
	}
	for _, role := range roles {
		if err := validateBuiltinRoleRoute(role, candidates); err != nil {
			t.Errorf("%s must be configurable: %v", role, err)
		}
	}
	if len(builtinRoleIDs) != len(roles) {
		t.Errorf("allowlist has %d roles, want %d", len(builtinRoleIDs), len(roles))
	}
	for _, role := range []string{"", "builtin_unknown", "writer", "builtin_Writer", "builtin_writer "} {
		if err := validateBuiltinRoleRoute(role, candidates); err == nil {
			t.Errorf("%q must be rejected", role)
		}
	}
}

type recordingQuerier struct {
	sql  string
	args []any
}

func (q *recordingQuerier) Exec(_ context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	q.sql = sql
	q.args = args
	return pgconn.NewCommandTag("DELETE 0"), nil
}

func (q *recordingQuerier) Query(context.Context, string, ...any) (pgx.Rows, error) { return nil, nil }
func (q *recordingQuerier) QueryRow(context.Context, string, ...any) pgx.Row        { return nil }

func TestDeleteBuiltinRoleRouteValidatesRoleAndScopesByUser(t *testing.T) {
	svc := NewService(nil)
	for _, bad := range []string{"", "builtin_unknown", "role_123", "reviewer"} {
		if err := svc.DeleteBuiltinRoleRoute(context.Background(), "user_1", bad); err == nil {
			t.Fatalf("DeleteBuiltinRoleRoute(%q) must fail validation", bad)
		}
	}

	q := &recordingQuerier{}
	if err := deleteBuiltinRoleRoute(context.Background(), q, "user_osslocal", "builtin_reviewer"); err != nil {
		t.Fatalf("deleteBuiltinRoleRoute unexpected error: %v", err)
	}
	if len(q.args) != 2 || q.args[0] != "user_osslocal" || q.args[1] != "builtin_reviewer" {
		t.Fatalf("deleteBuiltinRoleRoute args = %#v, want [user_osslocal builtin_reviewer]", q.args)
	}
}
