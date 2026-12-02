package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib"
)

func TestShouldAutoMigrateHonorsFlagAndEnvironment(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		args    []string
		env     string
		want    bool
		wantErr bool
	}{
		{name: "default off", args: nil, env: "", want: false},
		{name: "flag enables", args: []string{"--oss-migrate"}, env: "", want: true},
		{name: "explicit false flag overrides env", args: []string{"--oss-migrate=false"}, env: "1", want: false},
		{name: "env 1 enables", args: nil, env: "1", want: true},
		{name: "env true enables", args: nil, env: " TRUE ", want: true},
		{name: "env 0 stays off", args: nil, env: "0", want: false},
		{name: "unknown flag fails closed", args: []string{"--unknown-flag"}, env: "", wantErr: true},
	}
	for _, tc := range cases {
		got, err := shouldAutoMigrate(tc.args, func(k string) string {
			if k == ossAutoMigrateEnv {
				return tc.env
			}
			return ""
		})
		if tc.wantErr {
			if err == nil {
				t.Fatalf("%s: expected flag error", tc.name)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Fatalf("%s: got (%v, %v), want (%v, nil)", tc.name, got, err, tc.want)
		}
	}
}

func TestRunOSSMigrationsFailsClosedOnBrokenDatabaseAndSkipsNilPool(t *testing.T) {
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	mustRunOSSMigrations(context.Background(), nil, quiet)

	sqlDB, err := sql.Open("pgx", "postgres://127.0.0.1:1/invalid?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	_ = sqlDB.Close()
	if err := runOSSMigrations(context.Background(), sqlDB); err == nil {
		t.Fatal("expected migration against closed sql.DB to fail closed")
	}
}

func TestEndpointFileAtomicPublishEphemeralPortAndPIDScopedCleanup(t *testing.T) {
	dir := t.TempDir()
	endpointPath := filepath.Join(dir, "oss-api.endpoint.json")
	t.Setenv(ossEndpointFileEnv, endpointPath)
	t.Setenv(ossSupervisorEpochEnv, "7")

	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	listener, cleanup := mustListenAndPublishEndpoint("127.0.0.1:0", quiet)
	defer func() { _ = listener.Close() }()

	port, err := listenerPort(listener.Addr())
	if err != nil || port < 1 || port > 65535 {
		t.Fatalf("listener port = %d, err = %v", port, err)
	}
	if runtime.GOOS != "windows" {
		info, statErr := os.Lstat(endpointPath)
		if statErr != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0o600 {
			t.Fatalf("endpoint file mode = %v, err = %v, want regular 0600", info, statErr)
		}
	}
	raw, err := os.ReadFile(endpointPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(string(raw), "\n") {
		t.Fatalf("endpoint file should end with newline: %q", string(raw))
	}
	var got ossEndpointRecord
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	wantURL := "http://127.0.0.1:" + strings.Split(listener.Addr().String(), ":")[1]
	if got.URL != wantURL || got.PID != os.Getpid() || got.Epoch != 7 {
		t.Fatalf("record = %+v, want url=%q pid=%d epoch=7", got, wantURL, os.Getpid())
	}

	cleanup()
	if _, err := os.Lstat(endpointPath); !os.IsNotExist(err) {
		t.Fatalf("expected owned endpoint file to be removed on shutdown, got err=%v", err)
	}
}

func TestEndpointCleanupPreservesNewerInstancePIDAndRejectsSymlinkParent(t *testing.T) {
	dir := t.TempDir()
	endpointPath := filepath.Join(dir, "oss-api.endpoint.json")
	newerPID := os.Getpid() + 99999
	if err := writeOSSEndpointFile(endpointPath, 54321, newerPID, 2); err != nil {
		t.Fatal(err)
	}
	removeOSSEndpointFileIfOwned(endpointPath, os.Getpid())
	raw, err := os.ReadFile(endpointPath)
	if err != nil {
		t.Fatalf("newer instance endpoint file was deleted by older PID cleanup: %v", err)
	}
	var kept ossEndpointRecord
	if err := json.Unmarshal(raw, &kept); err != nil || kept.PID != newerPID || kept.Epoch != 2 {
		t.Fatalf("preserved record = %+v, err = %v", kept, err)
	}
	removeOSSEndpointFileIfOwned(endpointPath, newerPID)
	if _, err := os.Lstat(endpointPath); !os.IsNotExist(err) {
		t.Fatalf("expected matching PID cleanup to remove file, err=%v", err)
	}

	if runtime.GOOS != "windows" {
		realDir := filepath.Join(dir, "real")
		if err := os.MkdirAll(realDir, 0o700); err != nil {
			t.Fatal(err)
		}
		linkDir := filepath.Join(dir, "symlink-parent")
		if err := os.Symlink(realDir, linkDir); err != nil {
			t.Fatal(err)
		}
		if err := writeOSSEndpointFile(filepath.Join(linkDir, "oss-api.endpoint.json"), 8080, os.Getpid(), 1); err == nil {
			t.Fatal("writeOSSEndpointFile must refuse a symlinked parent directory")
		}
	}
}
