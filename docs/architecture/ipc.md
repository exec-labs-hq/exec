# Architecture: Desktop IPC & Process Boundaries

Authoritative reference for inter-process communication (IPC) between the React Frontend, Tauri Rust Host, and background engine/supervisor daemons.

## 1. Boundary Topology

```text
React 19 (WebKit WKWebView)
       │
       │ invokeFinite(cmd, payload) [45s watchdog]
       ▼
Tauri v2 Host (src-tauri)
       │
       ├─ stdio / JSON-RPC / NDJSON ──► Background Daemons (execd, execm)
       ├─ Unix Domain Socket / HTTP ──► Go API Gateway (services/api)
       └─ Process Pipes ──────────────► Coding Harness Hosts
```

## 2. Invariants

1. **Watchdog Bound:** Every IPC call from UI to Tauri must route through `ui/platform/tauri/client.ts` (`invokeFinite`). Never call Tauri's raw `invoke()` without timeout protection.
2. **Untrusted UI:** React UI is untrusted. The Rust host validates every path, worktree, and argument before executing host operations.
3. **Structured Errors:** IPC failures return structured error envelopes (`{ code, message, retryable }`). Never expose raw Rust panics or internal stack traces to the frontend.
4. **Finite Cancellation:** Operations in flight must be cancellable via Tauri cancellation tokens or abort signals.
