package middleware

import (
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
)

// RequireLoopback refuses any request whose peer address or Host header is not
// strictly loopback. Mounting it on the root OSS router guards every route,
// including unauthenticated probes and completion assets, against LAN callers
// and DNS rebinding.
func RequireLoopback(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !IsLoopbackRemote(r.RemoteAddr) {
			rejectOSSNonLoopback(w, r, "non_loopback")
			return
		}
		if !IsLoopbackHost(r.Host) {
			rejectOSSNonLoopback(w, r, "non_loopback_host")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// IsLoopbackRemote reports whether a RemoteAddr ("ip:port") is strictly loopback:
// 127.0.0.1, ::1, or the IPv4-mapped ::ffff:127.0.0.1. Anything else, including unparseable input, is false.
func IsLoopbackRemote(remoteAddr string) bool {
	host, port, err := net.SplitHostPort(strings.TrimSpace(remoteAddr))
	if err != nil || port == "" {
		return false
	}
	return isLoopbackIP(host)
}

// IsLoopbackHost reports whether an HTTP Host header names this machine: "localhost", "127.0.0.1",
// or "::1" / "[::1]", with an optional valid port. Anything else (for example a rebound attacker
// domain) is false, as is an empty Host.
func IsLoopbackHost(rawHost string) bool {
	host, ok := splitHostPort(strings.TrimSpace(rawHost))
	if !ok {
		return false
	}
	return strings.EqualFold(host, "localhost") || isLoopbackIP(host)
}

// IsLoopbackOrigin reports whether a browser Origin header is a trusted local origin: the desktop
// webview origins (tauri://localhost, http://tauri.localhost) or an http origin on a loopback host.
// An empty Origin is not an origin at all and is the caller's decision to allow.
func IsLoopbackOrigin(rawOrigin string) bool {
	u, err := url.Parse(strings.TrimSpace(rawOrigin))
	if err != nil || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	switch strings.ToLower(u.Scheme) {
	case "tauri":
		return strings.EqualFold(u.Host, "localhost")
	case "http":
		if strings.EqualFold(u.Host, "tauri.localhost") {
			return true
		}
		return IsLoopbackHost(u.Host)
	default:
		return false
	}
}

func splitHostPort(value string) (string, bool) {
	if value == "" {
		return "", false
	}
	if strings.HasPrefix(value, "[") {
		end := strings.IndexByte(value, ']')
		if end < 0 {
			return "", false
		}
		rest := value[end+1:]
		if rest != "" && !validPortSuffix(rest) {
			return "", false
		}
		return value[1:end], true
	}
	if strings.Count(value, ":") > 1 {
		// Bare IPv6 such as "::1" cannot carry a port.
		return value, true
	}
	host, port, found := strings.Cut(value, ":")
	if found && !validPort(port) {
		return "", false
	}
	return host, host != ""
}

func validPortSuffix(rest string) bool {
	return strings.HasPrefix(rest, ":") && validPort(rest[1:])
}

func validPort(port string) bool {
	n, err := strconv.Atoi(port)
	return err == nil && n >= 1 && n <= 65535 && strconv.Itoa(n) == port
}

func isLoopbackIP(host string) bool {
	if zone := strings.IndexByte(host, '%'); zone >= 0 {
		host = host[:zone]
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	return addr == loopbackIPv4 || addr == netip.IPv6Loopback()
}

var loopbackIPv4 = netip.MustParseAddr("127.0.0.1")
