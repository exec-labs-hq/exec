package osstoken

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func tokenPath(t *testing.T) string {
	t.Helper()
	return filepath.Join(t.TempDir(), "nested", FileName)
}

func TestLoadOrCreateMintsA0600CSPRNGSecretOnce(t *testing.T) {
	path := tokenPath(t)
	first, err := LoadOrCreate(path)
	if err != nil {
		t.Fatal(err)
	}
	if !validToken(first) {
		t.Fatalf("token %q is not 64 lower-case hex characters", first)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(path)
		if err != nil || info.Mode().Perm() != 0o600 {
			t.Fatalf("mode = %v, err = %v, want 0600", info.Mode().Perm(), err)
		}
	}
	second, err := LoadOrCreate(path)
	if err != nil || second != first {
		t.Fatalf("second load = %q, %v; want the same token %q", second, err, first)
	}
	if first == strings.Repeat("0", tokenLen) || first == "oss-local-token" {
		t.Fatal("token must be random, not a constant")
	}
}

func TestConcurrentFirstBootsAgreeOnOneToken(t *testing.T) {
	path := tokenPath(t)
	const n = 16
	tokens := make([]string, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			tokens[i], _ = LoadOrCreate(path)
		}()
	}
	wg.Wait()
	for i, token := range tokens {
		if !validToken(token) || token != tokens[0] {
			t.Fatalf("boot %d saw %q, boot 0 saw %q; every process must converge on one secret", i, token, tokens[0])
		}
	}
}

func TestInvalidFilesAreReplacedAtomically(t *testing.T) {
	cases := map[string]string{
		"short":     "abc123\n",
		"non-hex":   strings.Repeat("z", tokenLen),
		"uppercase": strings.Repeat("A", tokenLen),
		"empty":     "",
		"oversized": strings.Repeat("a", maxFileBytes+1),
		"constant":  "oss-local-token",
	}
	for name, content := range cases {
		t.Run(name, func(t *testing.T) {
			path := tokenPath(t)
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
				t.Fatal(err)
			}
			token, err := LoadOrCreate(path)
			if err != nil || !validToken(token) {
				t.Fatalf("token = %q, err = %v; want a freshly minted valid token", token, err)
			}
			again, err := read(path)
			if err != nil || again != token {
				t.Fatalf("on-disk token = %q, err = %v; want %q", again, err, token)
			}
		})
	}
}

func TestLooseModeIsTreatedAsLeakedAndRegenerated(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX permission bits")
	}
	path := tokenPath(t)
	leaked, err := LoadOrCreate(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	fresh, err := LoadOrCreate(path)
	if err != nil || fresh == leaked {
		t.Fatalf("fresh = %q, err = %v; a group/world-readable token must be replaced", fresh, err)
	}
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v, want 0600", info.Mode().Perm())
	}
}

func TestSymlinkIsRefusedAndNeverFollowed(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink creation needs privileges on Windows")
	}
	dir := t.TempDir()
	victim := filepath.Join(dir, "victim")
	planted := strings.Repeat("a", tokenLen)
	if err := os.WriteFile(victim, []byte(planted), 0o600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, FileName)
	if err := os.Symlink(victim, path); err != nil {
		t.Fatal(err)
	}
	if _, err := read(path); err == nil {
		t.Fatal("read must refuse a symlinked token file")
	}
	token, err := LoadOrCreate(path)
	if err != nil || token == planted {
		t.Fatalf("token = %q, err = %v; must not adopt the symlink target", token, err)
	}
	if info, _ := os.Lstat(path); info.Mode()&os.ModeSymlink != 0 {
		t.Fatal("the symlink must be replaced by a regular file")
	}
	if got, _ := os.ReadFile(victim); string(got) != planted {
		t.Fatal("the symlink target must be left untouched")
	}
}

func TestVerifierRejectsMissingWrongAndPublicTokens(t *testing.T) {
	v, err := Open(tokenPath(t))
	if err != nil {
		t.Fatal(err)
	}
	good := string(v.token)
	if !v.Verify(good) {
		t.Fatal("the valid token must verify")
	}
	wrong := strings.Repeat("0", tokenLen)
	for _, presented := range []string{"", "oss-local-token", wrong, good[:tokenLen-1], good + "0"} {
		if v.Verify(presented) {
			t.Fatalf("token %q must not verify", presented)
		}
	}
}

func TestVerifierPicksUpATokenMintedAfterBootAndBoundsReloads(t *testing.T) {
	path := tokenPath(t)
	v, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	clock := time.Unix(1_000, 0)
	v.now = func() time.Time { return clock }

	rotated := strings.Repeat("b", tokenLen)
	if err := os.WriteFile(path, []byte(rotated+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !v.Verify(rotated) {
		t.Fatal("a token written after boot must verify through the reload")
	}

	again := strings.Repeat("c", tokenLen)
	if err := os.WriteFile(path, []byte(again+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if v.Verify(again) {
		t.Fatal("a second mismatch inside the reload interval must not hit the disk")
	}
	clock = clock.Add(2 * reloadInterval)
	if !v.Verify(again) {
		t.Fatal("after the interval the reload must succeed")
	}
}

func TestPathHonorsTheOverride(t *testing.T) {
	want := filepath.Join(t.TempDir(), "x.token")
	t.Setenv(EnvFile, want)
	got, err := Path()
	if err != nil || got != want {
		t.Fatalf("Path() = %q, %v; want %q", got, err, want)
	}
}

func TestVerifierReloadsAtomicDaemonRotationImmediatelyAndRejectsUnsafeFiles(t *testing.T) {
	path := tokenPath(t)
	v, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	initial := string(v.token)
	clock := time.Unix(5_000, 0)
	v.now = func() time.Time { return clock }

	// Trigger a mismatch just before daemon restart so the reload cooldown is active.
	if v.Verify(strings.Repeat("f", tokenLen)) {
		t.Fatal("wrong token must be rejected")
	}

	// Simulate execd rotating oss-local.token atomically via staged temp file + rename (new inode).
	rotated := strings.Repeat("d", tokenLen)
	staged := filepath.Join(filepath.Dir(path), ".daemon-rotate.tmp")
	if err := os.WriteFile(staged, []byte(rotated+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(staged, path); err != nil {
		t.Fatal(err)
	}
	if !v.Verify(rotated) {
		t.Fatal("atomically rotated token must verify immediately without waiting for cooldown")
	}
	if v.Verify(initial) {
		t.Fatal("retired token must no longer verify after rotation")
	}

	if runtime.GOOS != "windows" {
		// World-readable replacement must be refused on reload.
		leaked := strings.Repeat("e", tokenLen)
		stagedLeak := filepath.Join(filepath.Dir(path), ".leak.tmp")
		if err := os.WriteFile(stagedLeak, []byte(leaked+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(stagedLeak, path); err != nil {
			t.Fatal(err)
		}
		clock = clock.Add(2 * reloadInterval)
		if v.Verify(leaked) {
			t.Fatal("world-readable rotated token file must be rejected")
		}

		// Symlink replacement must be refused on reload.
		planted := strings.Repeat("9", tokenLen)
		target := filepath.Join(t.TempDir(), "planted.token")
		if err := os.WriteFile(target, []byte(planted+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		_ = os.Remove(path)
		if err := os.Symlink(target, path); err != nil {
			t.Fatal(err)
		}
		clock = clock.Add(2 * reloadInterval)
		if v.Verify(planted) {
			t.Fatal("symlinked rotated token file must be rejected")
		}
	}
}
