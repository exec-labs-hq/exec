package orchestration

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

const vectorsDir = "../../../../docs/contracts/orchestration-vectors/"

func readFile(t *testing.T, path string) string {
	t.Helper()
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

// testPool opens the development database, or skips when none is configured.
func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("EXEC_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	pool, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func seedOrganization(t *testing.T, pool *pgxpool.Pool, suffix string) string {
	t.Helper()
	ctx := context.Background()
	user, org := "user_swarm"+suffix, "org_swarm"+suffix
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES($1,$2,true,'Swarm','Test')`, user, suffix+"@swarm.test"); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO organizations(id,name,slug,created_by_user_id)
		VALUES($1,'Swarm',$2,$3)`, org, "swarm-"+suffix, user); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, org)
		_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, user)
	})
	return org
}

func TestMigration000029SwarmSettingsRoundtrip(t *testing.T) {
	sql := readFile(t, "../../migrations/000029_orchestration_adhoc.sql")
	up := strings.SplitN(sql, "-- +goose Down", 2)[0]
	for _, want := range []string{
		"ADD COLUMN rsi_swarm_enabled boolean NOT NULL DEFAULT false",
		"ADD COLUMN can_delegate boolean NOT NULL DEFAULT false",
		"ADD COLUMN client_request_id text",
		"CREATE UNIQUE INDEX orchestration_roles_org_client_request_idx",
		"ON orchestration_roles (organization_id, client_request_id)",
		"WHERE client_request_id IS NOT NULL",
	} {
		if !strings.Contains(up, want) {
			t.Errorf("the up migration lacks %q", want)
		}
	}
	if got := strings.Count(up, "DROP COLUMN max_active_"); got != 2 {
		t.Errorf("both pinned concurrency columns must be dropped, found %d drops", got)
	}
	if DefaultSettings().RsiSwarmEnabled {
		t.Error("isolated worktrees stay off until a person turns them on, as the column default says")
	}

	pool := testPool(t)
	ctx := context.Background()
	repository := NewRepository(pool)
	org := seedOrganization(t, pool, "settings")
	if err := repository.UpsertSettings(ctx, org, DefaultSettings()); err != nil {
		t.Fatalf("the defaults must save once the pinned columns are gone: %v", err)
	}
	want := Settings{OpenTabsInBackground: false, DelegationEnabled: true, RsiSwarmEnabled: true}
	if err := repository.UpsertSettings(ctx, org, want); err != nil {
		t.Fatal(err)
	}
	got, found, err := repository.GetSettings(ctx, org)
	if err != nil || !found || got != want {
		t.Fatalf("settings did not round trip: %+v found=%v err=%v", got, found, err)
	}
}

func TestSaveRoleIdempotentByClientRequestID(t *testing.T) {
	id := func(text string) *string { return &text }
	input := RoleInput{
		Name: "Racer", Summary: "Races.", Instructions: "Race.", MutationCapability: "mutating",
		CanDelegate: true, ClientRequestID: id("save-retry-0001"),
		Candidates: []RoleCandidateInput{{InterfaceMode: "managed", HarnessID: "codex"}},
	}
	if err := validateRoleInput(input); err != nil {
		t.Fatalf("a role that can delegate with a request id is valid: %v", err)
	}
	for _, bad := range []string{"short", strings.Repeat("x", maxClientRequestID+1)} {
		input.ClientRequestID = id(bad)
		if err := validateRoleInput(input); err == nil {
			t.Errorf("a %d character request id must be refused", len(bad))
		}
	}
	for _, edge := range []string{strings.Repeat("x", minClientRequestID), strings.Repeat("x", maxClientRequestID)} {
		input.ClientRequestID = id(edge)
		if err := validateRoleInput(input); err != nil {
			t.Errorf("a %d character request id is the edge of the range: %v", len(edge), err)
		}
	}

	pool := testPool(t)
	repository := NewRepository(pool)
	org := seedOrganization(t, pool, "dedupe")
	input.ClientRequestID = id("save-retry-0002")
	roles := make([]Role, 2)
	errs := make([]error, 2)
	var wg sync.WaitGroup
	for i := range roles {
		wg.Add(1)
		go func() {
			defer wg.Done()
			roles[i], errs[i] = repository.SaveRole(context.Background(), org, input)
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if roles[0].ID != roles[1].ID || !roles[0].CanDelegate {
		t.Fatalf("a retried save must return the one role: %+v %+v", roles[0], roles[1])
	}
	var count int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM orchestration_roles WHERE organization_id=$1 AND built_in=false`, org).Scan(&count); err != nil || count != 1 {
		t.Fatalf("exactly one role row is expected, got %d (%v)", count, err)
	}
}

type vector struct {
	Name string `json:"name"`
	Item struct {
		Role string `json:"role"`
	} `json:"item"`
	Expect struct {
		Slug     string `json:"slug"`
		Source   string `json:"source"`
		Mutation string `json:"mutation"`
		Code     string `json:"code"`
	} `json:"expect"`
}

func loadVectors(t *testing.T, name string) []vector {
	t.Helper()
	var file struct {
		Cases []vector `json:"cases"`
	}
	if err := json.Unmarshal([]byte(readFile(t, vectorsDir+name)), &file); err != nil {
		t.Fatal(err)
	}
	if len(file.Cases) == 0 {
		t.Fatalf("%s has no cases", name)
	}
	return file.Cases
}

func TestSharedConformanceVectorsInGo(t *testing.T) {
	for _, v := range loadVectors(t, "role_resolver.json") {
		if v.Expect.Source == "builtin" && v.Expect.Slug != "" && !builtinRoleIDs["builtin_"+v.Expect.Slug] {
			t.Errorf("%s: %q is a built-in role in the vectors but not in Go", v.Name, v.Expect.Slug)
		}
		if v.Expect.Mutation != "" {
			in := RoleInput{Name: "V", MutationCapability: v.Expect.Mutation}
			if err := validateRoleInput(in); err != nil {
				t.Errorf("%s: Go refuses the vector's mutation %q: %v", v.Name, v.Expect.Mutation, err)
			}
		}
	}
	if len(loadVectors(t, "authority.json")) == 0 {
		t.Fatal("authority vectors are empty")
	}
}
