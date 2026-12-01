package ossruntime

import (
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/exec/api/internal/osstoken"
)

const (
	// ProvidersFileEnv overrides the saved-providers path for isolated QA and tests.
	ProvidersFileEnv = "EXEC_OSS_PROVIDERS_FILE"
	// ProvidersFileName is the desktop host's durable provider record inside the app data directory.
	ProvidersFileName = "oss-providers.json"
	// maxProvidersFileBytes bounds the read before allocation.
	maxProvidersFileBytes = 64 << 10
)

// ProvidersFilePath returns the saved-providers path: EXEC_OSS_PROVIDERS_FILE or the per-user default.
func ProvidersFilePath() (string, error) {
	if override := strings.TrimSpace(os.Getenv(ProvidersFileEnv)); override != "" {
		return override, nil
	}
	dir, err := osstoken.DataDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, ProvidersFileName), nil
}

type providerEntry struct {
	State  string `json:"state"`
	APIKey string `json:"api_key"`
}

type providersFile struct {
	Gemini     json.RawMessage `json:"gemini"`
	OpenRouter json.RawMessage `json:"openrouter"`
}

// ApplyProvidersFile resolves startup keys the way the desktop host does: a saved key overrides the
// environment, an explicit "cleared" entry forces the provider unconfigured even when the environment
// still carries a key (including every Gemini alias), and an absent entry leaves the environment value.
// Each entry is validated on its own, so one malformed entry never changes the other provider.
// A missing or unreadable file leaves both environment values untouched.
func ApplyProvidersFile(path string, envGemini, envOpenRouter string, logger *slog.Logger) (gemini, openRouter string) {
	gemini, openRouter = envGemini, envOpenRouter
	file, ok := readProvidersFile(path, logger)
	if !ok {
		return gemini, openRouter
	}
	gemini = resolveEntry("gemini", file.Gemini, gemini, logger)
	openRouter = resolveEntry("openrouter", file.OpenRouter, openRouter, logger)
	return gemini, openRouter
}

func readProvidersFile(path string, logger *slog.Logger) (providersFile, bool) {
	var file providersFile
	info, err := os.Lstat(path)
	if err != nil {
		if !os.IsNotExist(err) {
			logger.Warn("oss providers file unreadable", "reason", "stat_failed")
		}
		return file, false
	}
	if !info.Mode().IsRegular() || info.Size() > maxProvidersFileBytes {
		logger.Warn("oss providers file ignored", "reason", "not_a_bounded_regular_file")
		return file, false
	}
	f, err := os.Open(path)
	if err != nil {
		logger.Warn("oss providers file unreadable", "reason", "open_failed")
		return file, false
	}
	defer func() { _ = f.Close() }()
	raw, err := io.ReadAll(io.LimitReader(f, maxProvidersFileBytes))
	if err != nil || json.Unmarshal(raw, &file) != nil {
		logger.Warn("oss providers file ignored", "reason", "malformed_json")
		return providersFile{}, false
	}
	return file, true
}

func resolveEntry(provider string, raw json.RawMessage, envValue string, logger *slog.Logger) string {
	if len(raw) == 0 || string(raw) == "null" {
		return envValue
	}
	var entry providerEntry
	if err := json.Unmarshal(raw, &entry); err != nil {
		logger.Warn("oss providers entry ignored", "provider", provider, "reason", "malformed_entry")
		return envValue
	}
	switch entry.State {
	case "cleared":
		return ""
	case "set":
		key, err := normalizeAPIKey(entry.APIKey)
		if err != nil || key == "" {
			logger.Warn("oss providers entry ignored", "provider", provider, "reason", "invalid_key")
			return envValue
		}
		return key
	default:
		logger.Warn("oss providers entry ignored", "provider", provider, "reason", "unknown_state")
		return envValue
	}
}
