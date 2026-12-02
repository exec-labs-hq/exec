package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
)

const ossEndpointFileEnv, ossSupervisorEpochEnv, maxOSSEndpointBytes = "EXEC_OSS_API_ENDPOINT_FILE", "EXEC_OSS_SUPERVISOR_EPOCH", 1024

type ossEndpointRecord struct {
	URL   string `json:"url"`
	PID   int    `json:"pid"`
	Epoch uint64 `json:"epoch"`
}

func parseSupervisorEpoch(raw string) uint64 {
	if v, err := strconv.ParseUint(strings.TrimSpace(raw), 10, 64); err == nil && v > 0 {
		return v
	}
	return 1
}

func listenerPort(addr net.Addr) (int, error) {
	if tcpAddr, ok := addr.(*net.TCPAddr); ok && tcpAddr.Port >= 1 && tcpAddr.Port <= 65535 {
		return tcpAddr.Port, nil
	}
	if _, portStr, err := net.SplitHostPort(addr.String()); err == nil {
		if port, convErr := strconv.Atoi(portStr); convErr == nil && port >= 1 && port <= 65535 {
			return port, nil
		}
	}
	return 0, errors.New("listener port out of range")
}

func writeOSSEndpointFile(path string, port int, pid int, epoch uint64) error {
	if port < 1 || port > 65535 || pid <= 0 {
		return errors.New("invalid endpoint port or pid")
	}
	cleanPath := filepath.Clean(path)
	dir := filepath.Clean(filepath.Dir(cleanPath))
	dirInfo, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) && os.MkdirAll(dir, 0o700) == nil {
		dirInfo, err = os.Lstat(dir)
	}
	if err != nil || dirInfo.Mode()&os.ModeSymlink != 0 || !dirInfo.IsDir() {
		return errors.New("endpoint parent is not a real directory")
	}
	if existing, statErr := os.Lstat(cleanPath); statErr == nil && existing.IsDir() {
		return errors.New("endpoint path is a directory")
	}
	var suffix [8]byte
	if _, err := io.ReadFull(rand.Reader, suffix[:]); err != nil {
		return err
	}
	tempPath := filepath.Join(dir, ".oss-api-endpoint-"+hex.EncodeToString(suffix[:])+".tmp")
	f, err := os.OpenFile(tempPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tempPath) }()
	body, _ := json.Marshal(ossEndpointRecord{URL: fmt.Sprintf("http://127.0.0.1:%d", port), PID: pid, Epoch: epoch})
	if runtime.GOOS != "windows" {
		err = f.Chmod(0o600)
	}
	if _, writeErr := f.Write(append(body, '\n')); err == nil {
		err = writeErr
	}
	if syncErr := f.Sync(); err == nil {
		err = syncErr
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tempPath, cleanPath)
}

func removeOSSEndpointFileIfOwned(path string, pid int) {
	cleanPath := filepath.Clean(path)
	dirInfo, dirErr := os.Lstat(filepath.Clean(filepath.Dir(cleanPath)))
	info, fileErr := os.Lstat(cleanPath)
	if dirErr != nil || fileErr != nil || dirInfo.Mode()&os.ModeSymlink != 0 || !dirInfo.IsDir() ||
		!info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxOSSEndpointBytes ||
		(runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0) {
		return
	}
	f, err := os.Open(cleanPath)
	if err != nil {
		return
	}
	opened, statErr := f.Stat()
	raw, readErr := io.ReadAll(io.LimitReader(f, maxOSSEndpointBytes))
	_ = f.Close()
	var record ossEndpointRecord
	if statErr == nil && readErr == nil && os.SameFile(info, opened) &&
		json.Unmarshal(raw, &record) == nil && record.PID == pid {
		if latest, err := os.Lstat(cleanPath); err == nil && os.SameFile(opened, latest) {
			_ = os.Remove(cleanPath)
		}
	}
}

func mustListenAndPublishEndpoint(listenAddr string, logger *slog.Logger) (net.Listener, func()) {
	listener, err := net.Listen("tcp", listenAddr)
	if err != nil {
		logger.Error("http listener failed to bind", "addr", listenAddr, "error", err)
		os.Exit(1)
	}
	endpointPath := strings.TrimSpace(os.Getenv(ossEndpointFileEnv))
	if endpointPath == "" {
		return listener, func() {}
	}
	port, err := listenerPort(listener.Addr())
	if err == nil {
		err = writeOSSEndpointFile(endpointPath, port, os.Getpid(), parseSupervisorEpoch(os.Getenv(ossSupervisorEpochEnv)))
	}
	if err != nil {
		_ = listener.Close()
		logger.Error("oss endpoint file write failed", "error_kind", "endpoint_write_failed")
		os.Exit(1)
	}
	pid := os.Getpid()
	var once sync.Once
	return listener, func() { once.Do(func() { removeOSSEndpointFileIfOwned(endpointPath, pid) }) }
}
