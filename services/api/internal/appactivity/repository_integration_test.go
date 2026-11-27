package appactivity

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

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

func newUser(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	id := "user_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO users(id, email, email_verified) VALUES ($1, $2, true)`, id, id+"@example.com"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id = $1`, id) })
	return id
}

func TestRecordUpsertsOneRowPerInstallDayAndUnionsFeatures(t *testing.T) {
	pool := testPool(t)
	repo := NewRepository(pool)
	ctx := context.Background()
	user := newUser(t, pool)
	activity := Activity{UserID: user, InstallID: uuid.NewString(), AppVersion: "0.4.1", OS: "macos", Features: []string{"canvas"}}
	if err := repo.Record(ctx, activity); err != nil {
		t.Fatal(err)
	}
	activity.Features = []string{"terminal", "canvas"}
	activity.AppVersion = "0.4.2"
	activity.OrganizationID = "org_123"
	if err := repo.Record(ctx, activity); err != nil {
		t.Fatal(err)
	}
	var rows int
	var features []string
	var version, organization string
	if err := pool.QueryRow(ctx, `SELECT count(*) OVER (), app_version, organization_id, features
		FROM app_activity WHERE user_id = $1`, user).Scan(&rows, &version, &organization, &features); err != nil {
		t.Fatal(err)
	}
	if rows != 1 || version != "0.4.2" || organization != "org_123" || strings.Join(features, ",") != "canvas,terminal" {
		t.Fatalf("rows=%d version=%s org=%s features=%v", rows, version, organization, features)
	}
	var firstUses int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM app_feature_first_use WHERE user_id = $1`, user).Scan(&firstUses); err != nil {
		t.Fatal(err)
	}
	if firstUses != 2 {
		t.Fatalf("first-use rows = %d, want 2", firstUses)
	}
}

func TestRecordKeepsFirstDayAndOrganizationWhenLaterBatchesOmitThem(t *testing.T) {
	pool := testPool(t)
	repo := NewRepository(pool)
	ctx := context.Background()
	user := newUser(t, pool)
	base := Activity{UserID: user, InstallID: uuid.NewString(), AppVersion: "1.0.0", OS: "linux", OrganizationID: "org_keep", Features: []string{"memory"}}
	if err := repo.Record(ctx, base); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE app_feature_first_use SET first_day = first_day - 30 WHERE user_id = $1`, user); err != nil {
		t.Fatal(err)
	}
	base.OrganizationID, base.Features = "", nil
	if err := repo.Record(ctx, base); err != nil {
		t.Fatal(err)
	}
	base.Features = []string{"memory"}
	if err := repo.Record(ctx, base); err != nil {
		t.Fatal(err)
	}
	var organization string
	var oldFirstUse bool
	if err := pool.QueryRow(ctx, `SELECT max(organization_id) FROM app_activity WHERE user_id = $1`, user).Scan(&organization); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `SELECT first_day < (now() AT TIME ZONE 'utc')::date FROM app_feature_first_use WHERE user_id = $1`, user).Scan(&oldFirstUse); err != nil {
		t.Fatal(err)
	}
	if organization != "org_keep" || !oldFirstUse {
		t.Fatalf("organization=%q, first use preserved=%v", organization, oldFirstUse)
	}
}

func TestDeletingTheUserDeletesTheirActivity(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	user := newUser(t, pool)
	if err := NewRepository(pool).Record(ctx, Activity{UserID: user, InstallID: uuid.NewString(), AppVersion: "1", OS: "macos", Features: []string{"home"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM users WHERE id = $1`, user); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM app_activity WHERE user_id = $1) + (SELECT count(*) FROM app_feature_first_use WHERE user_id = $1)`, user).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 0 {
		t.Fatalf("%d rows survived the user", left)
	}
}

func TestValidateRefusesWhatTheSchemaWouldNotStore(t *testing.T) {
	good := Activity{UserID: "user_a", InstallID: uuid.NewString(), AppVersion: "1.2.3-beta+4", OS: "macos", Features: []string{"canvas"}}
	if err := good.Validate(); err != nil {
		t.Fatalf("good activity refused: %v", err)
	}
	for name, mutate := range map[string]func(*Activity){
		"no user":         func(a *Activity) { a.UserID = "" },
		"upper-case uuid": func(a *Activity) { a.InstallID = strings.ToUpper(a.InstallID) },
		"long version":    func(a *Activity) { a.AppVersion = strings.Repeat("1", 33) },
		"odd os":          func(a *Activity) { a.OS = "plan9" },
		"bad feature":     func(a *Activity) { a.Features = []string{"Not Valid"} },
		"too many":        func(a *Activity) { a.Features = make([]string, maxFeatures+1) },
		"long org":        func(a *Activity) { a.OrganizationID = strings.Repeat("o", 65) },
	} {
		a := good
		mutate(&a)
		if err := a.Validate(); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestRecordCapsDistinctInstallsPerDayAt16WhileUpdatingExisting(t *testing.T) {
	pool := testPool(t)
	repo := NewRepository(pool)
	ctx := context.Background()
	user := newUser(t, pool)
	installs := make([]string, 16)
	for i := range installs {
		installs[i] = uuid.NewString()
		if err := repo.Record(ctx, Activity{
			UserID: user, InstallID: installs[i], AppVersion: "1.0.0", OS: "macos", Features: []string{"home"},
		}); err != nil {
			t.Fatalf("install %d: %v", i, err)
		}
	}
	// A 17th distinct install on the same day must not create a 17th row.
	if err := repo.Record(ctx, Activity{
		UserID: user, InstallID: uuid.NewString(), AppVersion: "1.0.0", OS: "macos", Features: []string{"canvas"},
	}); err != nil {
		t.Fatalf("17th install returned error: %v", err)
	}
	var count int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM app_activity WHERE user_id = $1`, user).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 16 {
		t.Fatalf("distinct install rows = %d, want 16", count)
	}
	// Updating one of the admitted 16 installs must still succeed.
	if err := repo.Record(ctx, Activity{
		UserID: user, InstallID: installs[0], AppVersion: "2.0.0", OS: "macos", Features: []string{"terminal"},
	}); err != nil {
		t.Fatalf("updating existing install: %v", err)
	}
	var version string
	var features []string
	if err := pool.QueryRow(ctx, `SELECT app_version, features FROM app_activity WHERE user_id = $1 AND install_id = $2`,
		user, installs[0]).Scan(&version, &features); err != nil {
		t.Fatal(err)
	}
	if version != "2.0.0" || strings.Join(features, ",") != "home,terminal" {
		t.Fatalf("version=%q features=%v", version, features)
	}
}

func TestRecordBoundsUnionedFeaturesAt64(t *testing.T) {
	pool := testPool(t)
	repo := NewRepository(pool)
	ctx := context.Background()
	user := newUser(t, pool)
	install := uuid.NewString()
	for batch := range 3 {
		features := make([]string, 30)
		for i := range features {
			features[i] = fmt.Sprintf("surface_%02d", batch*30+i)
		}
		if err := repo.Record(ctx, Activity{
			UserID: user, InstallID: install, AppVersion: "1.0.0", OS: "macos", Features: features,
		}); err != nil {
			t.Fatalf("batch %d failed: %v", batch, err)
		}
	}
	var cardinality int
	if err := pool.QueryRow(ctx, `SELECT cardinality(features) FROM app_activity WHERE user_id = $1`, user).Scan(&cardinality); err != nil {
		t.Fatal(err)
	}
	if cardinality != 64 {
		t.Fatalf("cardinality(features) = %d, want 64", cardinality)
	}
}
