# Interface Contract: Event Stream & Push Notifications

Event contracts emitted from background daemons, Tauri host, and Go API to the frontend UI.

## Event Channels

1. **`harness:event`**: Streaming coding harness turn events (`text_delta`, `tool_call`, `tool_result`, `turn_finished`).
2. **`voice:state`**: Voice activity state changes (`listening`, `transcribing`, `error`, `idle`).
3. **`service:health`**: Daemon and gateway connectivity heartbeats.
4. **`workspace:change`**: File tree change events pushed from host file watcher.

Frontend listeners use typed subscriptions via `ui/platform/tauri/events.ts`.
