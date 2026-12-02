// Package osstoken manages the per-user local credential shared by the desktop host and the
// local API in Open-Source Mode.
//
// The desktop host and the API start independently and in any order, so the credential lives in
// a 0600 file at a deterministic per-user path. Whichever process starts first creates it with
// a CSPRNG secret. Neither process ever trusts a symlink, a wide-open mode, or a malformed file.
package osstoken

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	// EnvFile overrides the token path for isolated QA and tests.
	EnvFile = "EXEC_OSS_TOKEN_FILE"
	// AppDirName is the desktop application data directory name (the Tauri identifier).
	AppDirName = "com.exec.app"
	// FileName is the token file name inside the application data directory.
	FileName = "oss-local.token"
	// secretBytes is the CSPRNG entropy per token (32 bytes = 256 bits).
	secretBytes = 32
	// tokenLen is the encoded length of a valid token (lower-case hex).
	tokenLen = secretBytes * 2
	// maxFileBytes bounds the read before allocation; a valid file is tokenLen plus a newline.
	maxFileBytes = 256
	// reloadInterval bounds how often a mismatch may trigger a disk re-read.
	reloadInterval = time.Second
)

var errInvalidToken = errors.New("osstoken: token file is invalid")

// Path returns the token file path: EXEC_OSS_TOKEN_FILE when set, else the per-user default.
func Path() (string, error) {
	if override := strings.TrimSpace(os.Getenv(EnvFile)); override != "" {
		return override, nil
	}
	dir, err := DataDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, FileName), nil
}

// DataDir returns the per-user desktop application data directory shared with the desktop host.
func DataDir() (string, error) {
	base, err := appDataDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, AppDirName), nil
}

// appDataDir mirrors Tauri's app data base directory for each platform.
func appDataDir() (string, error) {
	switch runtime.GOOS {
	case "linux":
		if xdg := os.Getenv("XDG_DATA_HOME"); filepath.IsAbs(xdg) {
			return xdg, nil
		}
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, ".local", "share"), nil
	default:
		// macOS: ~/Library/Application Support. Windows: %APPDATA%.
		return os.UserConfigDir()
	}
}

// Verifier compares presented bearer tokens against the on-disk secret in constant time.
type Verifier struct {
	path string

	mu         sync.RWMutex
	token      []byte
	lastInfo   os.FileInfo
	lastReload time.Time
	now        func() time.Time
}

// Open creates the token file if it is missing or invalid and returns a Verifier for it.
func Open(path string) (*Verifier, error) {
	token, err := LoadOrCreate(path)
	if err != nil {
		return nil, err
	}
	info, _ := os.Lstat(path)
	return &Verifier{path: path, token: []byte(token), lastInfo: info, now: time.Now}, nil
}

// Verify reports whether presented equals the shared secret. On a mismatch it re-reads the file at
// most once per second, so a token minted by the desktop host after this process booted is accepted
// without letting a flood of bad guesses turn into a flood of disk reads.
func (v *Verifier) Verify(presented string) bool {
	if len(presented) != tokenLen {
		return false
	}
	if v.matches(presented) {
		return true
	}
	if !v.reload() {
		return false
	}
	return v.matches(presented)
}

func (v *Verifier) matches(presented string) bool {
	v.mu.RLock()
	defer v.mu.RUnlock()
	return subtle.ConstantTimeCompare([]byte(presented), v.token) == 1
}

func (v *Verifier) reload() bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	now := v.now()
	info, err := statValidTokenFile(v.path)
	if err != nil {
		v.lastReload = now
		return false
	}
	inodeReplaced := v.lastInfo != nil && !os.SameFile(v.lastInfo, info)
	if !inodeReplaced && now.Sub(v.lastReload) < reloadInterval {
		return false
	}
	v.lastReload = now
	fresh, opened, err := readOpened(v.path, info)
	if err != nil {
		return false
	}
	v.token = []byte(fresh)
	v.lastInfo = opened
	return true
}

// LoadOrCreate returns the valid token at path, minting a new one when it is missing or invalid.
func LoadOrCreate(path string) (string, error) {
	token, err := read(path)
	if err == nil {
		return token, nil
	}
	missing := errors.Is(err, os.ErrNotExist)
	if !missing && !errors.Is(err, errInvalidToken) {
		return "", err
	}
	return mint(path, missing)
}

func mint(path string, createOnly bool) (string, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return "", err
	}
	raw := make([]byte, secretBytes)
	if _, err := io.ReadFull(rand.Reader, raw); err != nil {
		return "", fmt.Errorf("osstoken: entropy unavailable: %w", err)
	}
	token := hex.EncodeToString(raw)
	staging, err := os.CreateTemp(filepath.Dir(path), ".oss-local-*.tmp")
	if err != nil {
		return "", err
	}
	defer func() { _ = os.Remove(staging.Name()) }()
	if err := writeStaged(staging, token); err != nil {
		return "", err
	}
	if createOnly {
		// Link fails when the other process won the race, which is the atomic create-if-missing.
		if err := os.Link(staging.Name(), path); err != nil {
			if errors.Is(err, os.ErrExist) {
				return read(path)
			}
			return "", err
		}
		return token, nil
	}
	if err := os.Rename(staging.Name(), path); err != nil {
		return "", err
	}
	return token, nil
}

func writeStaged(f *os.File, token string) error {
	if err := f.Chmod(0o600); err != nil && runtime.GOOS != "windows" {
		_ = f.Close()
		return err
	}
	if _, err := f.WriteString(token + "\n"); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}

// read returns the token at path or an error. It refuses symlinks, non-regular files, files readable
// by other users, oversized files, and anything that is not exactly 64 lower-case hex characters.
func read(path string) (string, error) {
	info, err := statValidTokenFile(path)
	if err != nil {
		return "", err
	}
	token, _, err := readOpened(path, info)
	return token, err
}

func statValidTokenFile(path string) (os.FileInfo, error) {
	dirInfo, err := os.Lstat(filepath.Clean(filepath.Dir(path)))
	if err != nil {
		return nil, err
	}
	if dirInfo.Mode()&os.ModeSymlink != 0 || !dirInfo.IsDir() {
		return nil, errInvalidToken
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxFileBytes {
		return nil, errInvalidToken
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return nil, errInvalidToken
	}
	return info, nil
}

func readOpened(path string, expected os.FileInfo) (string, os.FileInfo, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", nil, err
	}
	defer func() { _ = f.Close() }()
	opened, err := f.Stat()
	if err != nil {
		return "", nil, err
	}
	if !os.SameFile(expected, opened) {
		return "", nil, errInvalidToken
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxFileBytes))
	if err != nil {
		return "", nil, err
	}
	token := strings.TrimSpace(string(raw))
	if !validToken(token) {
		return "", nil, errInvalidToken
	}
	return token, opened, nil
}

func validToken(token string) bool {
	if len(token) != tokenLen {
		return false
	}
	for i := 0; i < len(token); i++ {
		c := token[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}
