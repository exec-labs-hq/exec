//! Supervise the Voice Input Host and translate its narrow NDJSON contract.
//!
//! This bridge deliberately has no coding-session, tool, worker, provider, or
//! approval API.  Harness Host owns those responsibilities.  Voice Input Host
//! owns only audio capture, final user transcripts, and local-memory requests.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use exec_fatal_record::FatalRecorder;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{oneshot, watch};

use crate::ipc::{
    emit_all, AudioLevel, ErrorEvent, EV_AUDIO_LEVEL, EV_ERROR, EV_STATE_CHANGED,
    EV_VOICE_TRANSCRIPT,
};
pub use crate::ndjson::WriteAcceptance;
use crate::ndjson::{NdjsonWriter, OutboundFrame, WriterLimits};
use crate::state::{AppState, Mode, SessionState};

use super::protocol::host;
use super::protocol::*;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);
const WRITER_STALL_TIMEOUT: Duration = Duration::from_secs(5);
const WRITER_WATCH_INTERVAL: Duration = Duration::from_millis(100);

const WRITER_LIMITS: WriterLimits = WriterLimits {
    normal_capacity: 32,
    priority_capacity: 16,
    log_tag: "voice-input",
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum CoalescedKey {
    Capture,
}

type VoiceInputWriter = NdjsonWriter<CoalescedKey>;

#[derive(Debug, Clone)]
pub struct ReadyInfo {
    pub voice_ok: bool,
    pub engine_ok: bool,
    pub realtime_model: String,
}

#[derive(Default)]
struct Inner {
    muted: bool,
    mode: Option<Mode>,
    snoozed_until: Option<Instant>,
    shutting_down: bool,
}

struct Shared {
    app: AppHandle,
    state_tx: watch::Sender<AppState>,
    writer: Arc<VoiceInputWriter>,
    child: Mutex<Option<Child>>,
    ready: OnceLock<ReadyInfo>,
    inner: Mutex<Inner>,
}

impl Shared {
    fn write_priority(&self, message: &HostToVoiceInput) -> WriteAcceptance {
        self.writer.priority(frame(message))
    }

    fn write_normal(&self, message: &HostToVoiceInput) -> WriteAcceptance {
        self.writer.normal(frame(message))
    }

    fn write_capture(&self, message: &HostToVoiceInput) -> WriteAcceptance {
        self.writer.coalesced(CoalescedKey::Capture, frame(message))
    }

    fn broadcast(&self, state: SessionState, mode: Option<Mode>, session_id: Option<String>) {
        let current = self.state_tx.borrow();
        if current.state == state && current.mode == mode && current.session_id == session_id {
            return;
        }
        drop(current);
        let snapshot = AppState {
            state,
            mode,
            session_id,
        };
        self.state_tx.send_replace(snapshot.clone());
        emit_all(&self.app, EV_STATE_CHANGED, snapshot);
    }

    fn snoozed(&self, action: &str) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if let Some(until) = inner.snoozed_until {
            if Instant::now() < until {
                eprintln!("[voice-input] {action} ignored while voice is snoozed");
                return true;
            }
            inner.snoozed_until = None;
        }
        false
    }
}

fn frame(message: &HostToVoiceInput) -> OutboundFrame {
    OutboundFrame {
        line: encode_host_message(message),
        label: message.safe_label(),
    }
}

/// One supervised Voice Input Host process.
pub struct VoiceInputBridge {
    shared: Arc<Shared>,
}

impl VoiceInputBridge {
    pub async fn spawn(app: AppHandle) -> Result<Self, String> {
        let root = resolve_core_root()?;
        let tsx = root.join("node_modules/.bin/tsx");
        let mut command = Command::new(&tsx);
        command
            .arg("src/voice-input/main.ts")
            .current_dir(&root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Ok(roots) = crate::workspace_paths::private_roots(&app) {
            command.env("EXEC_PRIVATE_ROOT", roots.root);
        }
        if let Some(recorder) = app.try_state::<Arc<FatalRecorder>>() {
            if let Some(directory) = recorder
                .event_directory()
                .and_then(|path| path.to_str().map(str::to_owned))
            {
                command.env("EXEC_DIAGNOSTICS_DIR", directory);
            }
            if matches!(recorder.build_channel(), "development" | "packaged") {
                command.env("EXEC_BUILD_CHANNEL", recorder.build_channel());
            }
        }
        if std::env::var_os("EXEC_ENGINE_PATH").is_none() {
            let audio_engine = bundled_audio_engine_path(&root);
            if audio_engine.is_file() {
                command.env("EXEC_ENGINE_PATH", audio_engine);
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let mut child = command.spawn().map_err(|error| {
            format!(
                "failed to start Voice Input Host '{}': {error}",
                tsx.display()
            )
        })?;
        let stdout = child.stdout.take().expect("stdout was piped");
        let stderr = child.stderr.take().expect("stderr was piped");
        let mut stdin = child.stdin.take().expect("stdin was piped");
        let hello = encode_host_message(&host::hello(VOICE_INPUT_PROTOCOL_VERSION));
        stdin
            .write_all(hello.as_bytes())
            .and_then(|()| stdin.flush())
            .map_err(|error| {
                kill_process_tree(&mut child);
                format!("failed to initialize Voice Input Host: {error}")
            })?;

        let shared = Arc::new(Shared {
            app,
            state_tx: watch::Sender::new(AppState::idle()),
            writer: VoiceInputWriter::spawn(stdin, WRITER_LIMITS),
            child: Mutex::new(Some(child)),
            ready: OnceLock::new(),
            inner: Mutex::new(Inner::default()),
        });
        spawn_writer_watchdog(&shared);
        forward_diagnostics(stderr);

        let (ready_tx, ready_rx) = oneshot::channel();
        {
            let shared = shared.clone();
            std::thread::spawn(move || reader_main(&shared, stdout, ready_tx));
        }
        let verdict = tokio::time::timeout(HANDSHAKE_TIMEOUT, ready_rx).await;
        let failure = match verdict {
            Ok(Ok(Ok(()))) => None,
            Ok(Ok(Err(message))) => Some(message),
            Ok(Err(_)) => Some("Voice Input Host closed before it became ready".to_string()),
            Err(_) => Some(format!(
                "Voice Input Host handshake timed out after {} seconds",
                HANDSHAKE_TIMEOUT.as_secs()
            )),
        };
        if let Some(message) = failure {
            shared.inner.lock().unwrap().shutting_down = true;
            if let Some(mut child) = shared.child.lock().unwrap().take() {
                kill_process_tree(&mut child);
            }
            return Err(message);
        }
        Ok(Self { shared })
    }

    pub fn state_rx(&self) -> watch::Receiver<AppState> {
        self.shared.state_tx.subscribe()
    }

    pub fn ready_info(&self) -> ReadyInfo {
        self.shared
            .ready
            .get()
            .cloned()
            .expect("ready info exists after spawn")
    }

    pub fn voice_muted(&self) -> bool {
        self.shared.inner.lock().unwrap().muted
    }

    pub fn update_auth(&self, token: String, expires_at: i64, generation: u64) {
        self.shared
            .write_priority(&host::auth_session(token, expires_at, generation));
    }

    pub fn clear_auth(&self) {
        self.shared.write_priority(&host::auth_cleared());
    }

    pub async fn wake_tap(&self) -> WriteAcceptance {
        if self.shared.snoozed("toggle capture") {
            return WriteAcceptance::Accepted;
        }
        self.shared.inner.lock().unwrap().mode = Some(Mode::PushToTalk);
        self.shared.write_capture(&host::toggle_capture())
    }

    pub async fn ptt_start(&self) -> WriteAcceptance {
        if self.shared.snoozed("push-to-talk") {
            return WriteAcceptance::Accepted;
        }
        self.shared.inner.lock().unwrap().mode = Some(Mode::PushToTalk);
        self.shared.write_capture(&host::ptt_start())
    }

    pub async fn ptt_stop(&self) -> WriteAcceptance {
        self.shared.write_priority(&host::ptt_stop())
    }

    pub async fn lock_handsfree(&self) -> WriteAcceptance {
        if self.shared.snoozed("hands-free capture") {
            return WriteAcceptance::Accepted;
        }
        self.shared.inner.lock().unwrap().mode = Some(Mode::HandsFree);
        self.shared.write_capture(&host::handsfree_start())
    }

    pub async fn bind_conversation(
        &self,
        conversation_id: String,
        realtime_model: Option<String>,
        realtime_voice: Option<String>,
    ) -> WriteAcceptance {
        self.shared.write_normal(&host::bind_conversation(
            conversation_id,
            realtime_model,
            realtime_voice,
        ))
    }

    pub async fn unbind_conversation(&self, conversation_id: String) -> WriteAcceptance {
        self.shared
            .write_priority(&host::unbind_conversation(conversation_id))
    }

    pub async fn release_voice(&self) -> WriteAcceptance {
        self.shared.write_priority(&host::release_voice())
    }

    pub async fn cancel_capture(&self) -> WriteAcceptance {
        let barge_in = self.shared.write_priority(&host::barge_in());
        let stop = self.shared.write_priority(&host::handsfree_stop());
        if barge_in == WriteAcceptance::Rejected || stop == WriteAcceptance::Rejected {
            WriteAcceptance::Rejected
        } else {
            WriteAcceptance::Accepted
        }
    }

    pub async fn end_session(&self) -> WriteAcceptance {
        self.shared.inner.lock().unwrap().mode = None;
        self.cancel_capture().await
    }

    pub async fn snooze(&self, minutes: u64) {
        self.shared.inner.lock().unwrap().snoozed_until =
            Some(Instant::now() + Duration::from_secs(minutes.saturating_mul(60)));
        let _ = self.end_session().await;
    }

    pub async fn set_voice_muted(&self, muted: bool) -> WriteAcceptance {
        self.shared.write_priority(&host::set_voice_muted(muted))
    }

    pub async fn retry_voice(&self) -> WriteAcceptance {
        self.shared.write_priority(&host::retry_voice())
    }

    pub async fn memory_search(&self, query: String, kind: Option<String>) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_search(query, kind))
    }

    pub async fn memory_get(&self, id: String) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_get(id))
    }

    pub async fn memory_list(
        &self,
        filters: Option<serde_json::Value>,
        limit: Option<u32>,
        cursor: Option<String>,
    ) -> WriteAcceptance {
        self.shared
            .write_normal(&host::memory_list(filters, limit, cursor))
    }

    pub async fn memory_create(
        &self,
        node: serde_json::Value,
        edges: Vec<serde_json::Value>,
    ) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_create(node, edges))
    }

    pub async fn memory_update(&self, id: String, patch: serde_json::Value) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_update(id, patch))
    }

    pub async fn memory_delete(&self, id: String) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_delete(id))
    }

    pub async fn memory_pin(&self, id: String, pinned: bool) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_pin(id, pinned))
    }

    pub async fn memory_forget(&self, id: String) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_forget(id))
    }

    pub async fn memory_get_stats(&self) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_get_stats())
    }

    pub fn shutdown(&self) {
        {
            let mut inner = self.shared.inner.lock().unwrap();
            if inner.shutting_down {
                return;
            }
            inner.shutting_down = true;
        }
        self.shared.write_priority(&host::shutdown());
        self.shared.writer.begin_close();
        if !self.shared.writer.wait_closed(SHUTDOWN_GRACE) {
            eprintln!("[voice-input] writer did not close within {SHUTDOWN_GRACE:?}");
        }
        let Some(mut child) = self.shared.child.lock().unwrap().take() else {
            return;
        };
        let deadline = Instant::now() + SHUTDOWN_GRACE;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(50))
                }
                Ok(None) | Err(_) => {
                    kill_process_tree(&mut child);
                    break;
                }
            }
        }
    }
}

impl Drop for VoiceInputBridge {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn spawn_writer_watchdog(shared: &Arc<Shared>) {
    let shared = Arc::downgrade(shared);
    std::thread::Builder::new()
        .name("voice-input-writer-watchdog".into())
        .spawn(move || loop {
            std::thread::sleep(WRITER_WATCH_INTERVAL);
            let Some(shared) = shared.upgrade() else {
                return;
            };
            if shared.inner.lock().unwrap().shutting_down {
                return;
            }
            if !shared.writer.stalled(Instant::now(), WRITER_STALL_TIMEOUT) {
                continue;
            }
            if !shared.writer.claim_watchdog() {
                return;
            }
            eprintln!("[voice-input] writer stalled; stopping process tree");
            shared.writer.mark_unhealthy();
            emit_voice_runtime_failure(&shared.app);
            if let Some(mut child) = shared.child.lock().unwrap().take() {
                kill_process_tree(&mut child);
            }
            return;
        })
        .expect("voice input writer watchdog starts");
}

fn forward_diagnostics(stderr: std::process::ChildStderr) {
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines() {
            match line {
                Ok(line) => eprintln!("[voice-input] {line}"),
                Err(_) => return,
            }
        }
    });
}

fn kill_process_tree(child: &mut Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn resolve_core_root() -> Result<PathBuf, String> {
    if let Some(root) = std::env::var_os("EXEC_TS_ROOT") {
        return Ok(PathBuf::from(root));
    }
    let mut starts = Vec::new();
    if let Ok(executable) = std::env::current_exe() {
        if let Some(directory) = executable.parent() {
            starts.push(directory.to_path_buf());
        }
    }
    if let Ok(directory) = std::env::current_dir() {
        starts.push(directory);
    }
    for start in &starts {
        let mut directory = Some(start.as_path());
        while let Some(candidate_root) = directory {
            for candidate in [
                candidate_root.to_path_buf(),
                candidate_root.join("packages/core"),
            ] {
                if package_is_exec_core(&candidate.join("package.json")) {
                    return Ok(candidate);
                }
            }
            directory = candidate_root.parent();
        }
    }
    Err("could not locate packages/core; set EXEC_TS_ROOT".to_string())
}

fn bundled_audio_engine_path(core_root: &Path) -> PathBuf {
    core_root.join("../engine/target/release/exec-audiod")
}

#[cfg(test)]
mod tests {
    use super::bundled_audio_engine_path;
    use std::path::Path;

    #[test]
    fn bundled_audio_engine_path_uses_exec_audiod() {
        assert_eq!(
            bundled_audio_engine_path(Path::new("/repo/packages/core")),
            Path::new("/repo/packages/core/../engine/target/release/exec-audiod")
        );
    }
}

fn package_is_exec_core(path: &std::path::Path) -> bool {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| {
            value
                .get("name")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        })
        .as_deref()
        == Some("exec-core")
}

#[derive(Default)]
struct ReaderState {
    last_muted: Option<bool>,
    last_error: Option<String>,
    saw_fatal: bool,
}

fn reader_main(
    shared: &Arc<Shared>,
    stdout: ChildStdout,
    ready_tx: oneshot::Sender<Result<(), String>>,
) {
    let mut ready_tx = Some(ready_tx);
    let mut state = ReaderState::default();
    for line in BufReader::new(stdout).lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let message = match decode_voice_input_line(&line) {
            Ok(message) => message,
            Err(error) => {
                let prefix: String = line.chars().take(2_000).collect();
                eprintln!("[voice-input] dropped invalid frame ({error}): {prefix}");
                continue;
            }
        };
        match message {
            VoiceInputToHost::ReadyMessage(message) => {
                let Some(tx) = ready_tx.take() else {
                    eprintln!("[voice-input] duplicate ready ignored");
                    continue;
                };
                if message.v != i64::from(VOICE_INPUT_PROTOCOL_VERSION) {
                    let _ = tx.send(Err(format!(
                        "Voice Input Host protocol version mismatch: host {VOICE_INPUT_PROTOCOL_VERSION}, child {}",
                        message.v
                    )));
                    return;
                }
                let _ = shared.ready.set(ReadyInfo {
                    voice_ok: message.voice_ok,
                    engine_ok: message.engine_ok,
                    realtime_model: message.realtime_model,
                });
                let _ = tx.send(Ok(()));
            }
            VoiceInputToHost::FatalMessage(message) => {
                state.saw_fatal = true;
                if let Some(tx) = ready_tx.take() {
                    let _ = tx.send(Err(message.message));
                    return;
                }
                shared.writer.mark_unhealthy();
                emit_voice_runtime_failure(&shared.app);
            }
            _ if ready_tx.is_some() => {
                eprintln!("[voice-input] ignored pre-ready frame");
            }
            VoiceInputToHost::AuthTokenRequiredMessage(message) => {
                let Some(service) = shared.app.try_state::<Arc<crate::auth::AuthService>>() else {
                    continue;
                };
                let service = service.inner().clone();
                let shared = shared.clone();
                tauri::async_runtime::spawn(async move {
                    match crate::auth::ensure_or_request_refresh(
                        &shared.app,
                        &service,
                        message.min_validity_seconds.max(0),
                    )
                    .await
                    {
                        Ok(Some(session)) => {
                            shared.write_priority(&host::auth_session(
                                session.token,
                                session.expires_at,
                                session.generation,
                            ));
                        }
                        Ok(None) => {}
                        Err(error) => {
                            eprintln!("[voice-input] auth token request failed: {error}");
                        }
                    }
                });
            }
            VoiceInputToHost::VoiceSnapshotMessage(message) => {
                apply_snapshot(shared, message, &mut state)
            }
            VoiceInputToHost::LevelMessage(message) => {
                let rms = message.v.clamp(0.0, 1.0) as f32;
                emit_all(
                    &shared.app,
                    EV_AUDIO_LEVEL,
                    AudioLevel {
                        rms,
                        peaks: vec![rms; 8],
                    },
                );
            }
            VoiceInputToHost::RealtimeSessionStartedMessage(message) => {
                if let Err(error) = persist_realtime_session_started(shared, &message) {
                    eprintln!("[voice-input] realtime session start persistence failed: {error}");
                }
            }
            VoiceInputToHost::RealtimeSessionEndedMessage(message) => {
                if let Err(error) = persist_realtime_session_ended(
                    shared,
                    &message.realtime_session_id,
                    &message.reason,
                    message.ended_at,
                ) {
                    eprintln!("[voice-input] realtime session end persistence failed: {error}");
                }
            }
            VoiceInputToHost::RealtimeTranscriptMessage(message) => emit_all(
                &shared.app,
                EV_VOICE_TRANSCRIPT,
                serde_json::json!({
                    "messageId": message.message_id,
                    "text": message.text,
                    "createdAt": message.created_at,
                    "conversationId": message.conversation_id,
                }),
            ),
            VoiceInputToHost::RealtimeUsageMessage(message) => {
                if let Err(error) = persist_realtime_usage(shared, &message) {
                    eprintln!("[voice-input] realtime usage persistence failed: {error}");
                }
            }
            VoiceInputToHost::MemoryEventMessage(message) => emit_memory_event(shared, message),
        }
    }
    if !shared.inner.lock().unwrap().shutting_down && !state.saw_fatal && ready_tx.is_none() {
        shared.writer.mark_unhealthy();
        emit_voice_runtime_failure(&shared.app);
    }
}

fn apply_snapshot(shared: &Arc<Shared>, message: VoiceSnapshotMessage, reader: &mut ReaderState) {
    shared.inner.lock().unwrap().muted = message.muted;
    if reader.last_muted != Some(message.muted) {
        reader.last_muted = Some(message.muted);
        emit_all(
            &shared.app,
            crate::ipc::EV_VOICE_MUTED,
            crate::ipc::VoiceMuted {
                muted: message.muted,
            },
        );
    }
    if reader.last_error != message.error {
        if let Some(error) = &message.error {
            emit_all(
                &shared.app,
                EV_ERROR,
                ErrorEvent {
                    kind: "voice".into(),
                    message: error.clone(),
                    fix_deeplink: None,
                    transient: true,
                },
            );
        }
        reader.last_error.clone_from(&message.error);
    }
    let (state, mode) = match message.state {
        VoiceInputState::Idle => (SessionState::Idle, None),
        VoiceInputState::Listening => (SessionState::PttCapture, Some(Mode::PushToTalk)),
        VoiceInputState::Locked => (SessionState::HandsfreeLocked, Some(Mode::HandsFree)),
        VoiceInputState::Error => (SessionState::Error, None),
    };
    shared.broadcast(
        state,
        mode,
        if state == SessionState::Idle {
            None
        } else {
            message.conversation_id
        },
    );
}

fn emit_memory_event(shared: &Arc<Shared>, message: MemoryEventMessage) {
    let event = match message.kind {
        VoiceMemoryEventKind::MemoryResult => crate::ipc::EV_MEMORY_RESULT,
        VoiceMemoryEventKind::MemoryItem => crate::ipc::EV_MEMORY_ITEM,
        VoiceMemoryEventKind::MemoryList => crate::ipc::EV_MEMORY_LIST,
        VoiceMemoryEventKind::MemoryStats => crate::ipc::EV_MEMORY_STATS,
        VoiceMemoryEventKind::MemoryChanged => crate::ipc::EV_MEMORY_CHANGED,
    };
    emit_all(
        &shared.app,
        event,
        serde_json::to_value(message.payload).unwrap_or_default(),
    );
}

fn persist_realtime_session_started(
    shared: &Arc<Shared>,
    message: &RealtimeSessionStartedMessage,
) -> Result<(), String> {
    let store = shared
        .app
        .try_state::<Arc<crate::store::Store>>()
        .ok_or_else(|| "store unavailable".to_string())?;
    let auth = shared
        .app
        .try_state::<Arc<crate::auth::AuthService>>()
        .ok_or_else(|| "auth unavailable".to_string())?;
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    store.insert_realtime_session(crate::store::NewRealtimeSession {
        id: &message.realtime_session_id,
        conversation_id: &message.conversation_id,
        user_id: &user_id,
        provider: &message.provider,
        model: &message.model,
        voice: &message.voice,
        predecessor_id: message.predecessor_id.as_deref(),
        surface: &message.surface,
        started_at: message.started_at,
    })
}

fn persist_realtime_session_ended(
    shared: &Arc<Shared>,
    id: &str,
    reason: &str,
    ended_at: i64,
) -> Result<(), String> {
    let store = shared
        .app
        .try_state::<Arc<crate::store::Store>>()
        .ok_or_else(|| "store unavailable".to_string())?;
    store.end_realtime_session(id, reason, ended_at)
}

fn persist_realtime_usage(
    shared: &Arc<Shared>,
    message: &RealtimeUsageMessage,
) -> Result<(), String> {
    let store = shared
        .app
        .try_state::<Arc<crate::store::Store>>()
        .ok_or_else(|| "store unavailable".to_string())?;
    let auth = shared
        .app
        .try_state::<Arc<crate::auth::AuthService>>()
        .ok_or_else(|| "auth unavailable".to_string())?;
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    // Stamp the organization that is active right now. The outbox never
    // rewrites it later, so a Workspace switch cannot re-attribute this event.
    let organization_id = auth.active_organization_id();
    store.record_usage_event(crate::store::NewUsageEvent {
        id: &message.request_id,
        request_id: &message.request_id,
        user_id: &user_id,
        organization_id: organization_id.as_deref(),
        thread_id: None,
        realtime_session_id: Some(&message.realtime_session_id),
        capability: "realtime",
        path: "direct",
        provider: &message.provider,
        model_requested: &message.model,
        model_resolved: &message.model,
        status: "ok",
        cost_source: "",
        cost_accuracy: "unknown",
        cost_status: "unavailable",
        input_tokens: message.input_tokens,
        output_tokens: message.output_tokens,
        cached_read_tokens: message.cached_read_tokens,
        audio_input_tokens: message.audio_input_tokens,
        audio_output_tokens: message.audio_output_tokens,
        total_tokens: message.total_tokens,
        audio_input_ms: 0,
        audio_output_ms: 0,
        total_cost_usd: "0",
        now: message.created_at,
        synced_at: None,
    })?;
    crate::usage_sync::schedule(shared.app.clone());
    Ok(())
}

fn emit_voice_runtime_failure(app: &AppHandle) {
    let _ = app.emit("exec:voice-input-runtime-failed", ());
}
