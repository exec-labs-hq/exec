//! Supervise the Voice Input Host and translate its narrow NDJSON contract.
//!
//! This bridge deliberately has no coding-session, tool, worker, provider, or
//! approval API.  Harness Host owns those responsibilities.  Voice Input Host
//! owns only audio capture and final user transcripts.

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use exec_fatal_record::FatalRecorder;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{oneshot, watch};

use crate::ipc::{emit_all, AudioLevel, ErrorEvent, EV_AUDIO_LEVEL, EV_ERROR, EV_STATE_CHANGED};
pub use crate::ndjson::WriteAcceptance;
use crate::ndjson::{NdjsonWriter, OutboundFrame, WriterLimits};
use crate::state::{AppState, Mode, SessionState};

use super::call_record::{self, CallRecorder};
use super::protocol::host;
use super::protocol::*;
use super::runtime_paths::resolve_voice_input_launch;
use super::{talk_cues, task_status};

#[path = "auth_admission.rs"]
mod auth_admission;
#[path = "call_end.rs"]
mod call_end;
#[path = "live_events.rs"]
mod live_events;
#[path = "ptt_edge.rs"]
mod ptt_edge;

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
    Ptt,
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
    call_id: Option<String>,
    bound_conversation_id: Option<String>,
    spoken_replies: bool,
    end_requested: bool,
}

struct Shared {
    app: AppHandle,
    state_tx: watch::Sender<AppState>,
    writer: Arc<VoiceInputWriter>,
    child: Mutex<Option<Child>>,
    ready: OnceLock<ReadyInfo>,
    inner: Mutex<Inner>,
    records: CallRecorder,
    auth_admission: AtomicU64,
    auth_scope: Mutex<Option<auth_admission::AuthScope>>,
}

impl Shared {
    fn write_priority(&self, message: &HostToVoiceInput) -> WriteAcceptance {
        let mut inner = self.inner.lock().unwrap();
        let accepted = self.writer.priority(frame(message));
        inner.call_command(message, accepted, false);
        accepted
    }

    fn write_normal(&self, message: &HostToVoiceInput) -> WriteAcceptance {
        let mut inner = self.inner.lock().unwrap();
        let accepted = self.writer.normal(frame(message));
        inner.call_command(message, accepted, false);
        accepted
    }

    fn cancel_call(&self, message: &HostToVoiceInput) -> WriteAcceptance {
        let hands_free = self.state_tx.borrow().mode == Some(Mode::HandsFree);
        let mut inner = self.inner.lock().unwrap();
        let accepted = ptt_edge::cancel(&self.writer, message);
        inner.call_command(message, accepted, hands_free);
        accepted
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
        let launch = resolve_voice_input_launch()?;
        let mut command = Command::new(&launch.program);
        command
            .arg(&launch.entrypoint)
            .current_dir(&launch.core_root)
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
        if launch.force_staged_engine || std::env::var_os("EXEC_ENGINE_PATH").is_none() {
            command.env("EXEC_ENGINE_PATH", &launch.engine_path);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let mut child = command.spawn().map_err(|error| {
            format!(
                "failed to start Voice Input Host '{}': {error}",
                launch.program.display()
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

        let app_for_records = app.clone();
        let shared = Arc::new(Shared {
            app,
            state_tx: watch::Sender::new(AppState::idle()),
            writer: VoiceInputWriter::spawn(stdin, WRITER_LIMITS),
            child: Mutex::new(Some(child)),
            ready: OnceLock::new(),
            inner: Mutex::new(Inner::default()),
            records: CallRecorder::spawn(app_for_records),
            auth_admission: AtomicU64::new(1),
            auth_scope: Mutex::new(None),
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

    pub fn update_auth(&self, token: String, expires_at: i64, _generation: u64) {
        self.shared.publish_auth(token, expires_at);
    }

    pub fn clear_auth(&self) {
        auth_admission::clear_auth(&self.shared.writer);
    }

    pub async fn wake_tap(&self) -> WriteAcceptance {
        if self.shared.snoozed("toggle capture") {
            return WriteAcceptance::Accepted;
        }
        self.shared.inner.lock().unwrap().mode = Some(Mode::PushToTalk);
        self.shared.write_capture(&host::toggle_capture())
    }

    pub fn ptt_start(&self) -> WriteAcceptance {
        if self.shared.snoozed("push-to-talk") {
            return WriteAcceptance::Accepted;
        }
        let (state, mode) = {
            let current = self.shared.state_tx.borrow();
            (current.state, current.mode)
        };
        let accepted = ptt_edge::write(&self.shared.writer, true);
        if accepted != WriteAcceptance::Rejected {
            let mut inner = self.shared.inner.lock().unwrap();
            inner.mode = Some(Mode::PushToTalk);
            inner.ptt_start_cue(state, mode);
        }
        accepted
    }

    pub fn ptt_stop(&self) -> WriteAcceptance {
        let mode = self.shared.state_tx.borrow().mode;
        let accepted = ptt_edge::write(&self.shared.writer, false);
        if accepted != WriteAcceptance::Rejected {
            self.shared.inner.lock().unwrap().ptt_stop_cue(mode);
        }
        accepted
    }

    pub fn toggle_handsfree(&self) -> WriteAcceptance {
        self.shared.cancel_call(&host::handsfree_toggle())
    }

    pub async fn lock_handsfree(&self) -> WriteAcceptance {
        if self.shared.snoozed("hands-free capture") {
            return WriteAcceptance::Accepted;
        }
        self.shared.inner.lock().unwrap().mode = Some(Mode::HandsFree);
        self.shared.write_capture(&host::handsfree_start())
    }

    /// `None` binds a spoken call that is not tied to a chat (the Tasks destination).
    pub async fn bind_conversation(
        &self,
        conversation_id: Option<String>,
        realtime_model: Option<String>,
        realtime_voice: Option<String>,
        spoken_replies: bool,
    ) -> WriteAcceptance {
        self.shared.write_normal(&host::bind_conversation(
            conversation_id,
            realtime_model,
            realtime_voice,
            spoken_replies,
        ))
    }

    /// Switch spoken replies for the conversation that is already bound.
    pub async fn set_spoken_replies(&self, enabled: bool) -> WriteAcceptance {
        self.shared.write_normal(&host::set_spoken_replies(enabled))
    }

    /// Switch the spoken voice for the conversation that is already bound. Empty means default.
    pub async fn set_voice(&self, voice: String) -> WriteAcceptance {
        self.shared.write_normal(&host::set_voice(voice))
    }

    /// Report what became of a request the spoken conversation made. Returns `Rejected` for a
    /// kind the host does not know, without writing anything.
    pub async fn delegation_update(
        &self,
        delegation_id: String,
        kind: &str,
        text: String,
    ) -> WriteAcceptance {
        match host::delegation_update(delegation_id, kind, text) {
            Some(message) => self.shared.write_normal(&message),
            None => WriteAcceptance::Rejected,
        }
    }

    /// Ask the voice to say one lesson line. Empty text is refused here, as the host refuses it.
    pub async fn narrate(&self, id: String, text: String) -> WriteAcceptance {
        if id.is_empty() || text.trim().is_empty() {
            return WriteAcceptance::Rejected;
        }
        self.shared.write_normal(&host::narrate(id, text))
    }

    /// Answer a function the voice model called. An empty id is refused here, as the host refuses it.
    pub async fn tool_result(&self, call_id: String, output: String) -> WriteAcceptance {
        if call_id.is_empty() {
            return WriteAcceptance::Rejected;
        }
        self.shared
            .write_normal(&host::tool_result(call_id, output))
    }

    pub async fn unbind_conversation(&self, conversation_id: String) -> WriteAcceptance {
        self.shared
            .write_priority(&host::unbind_conversation(conversation_id))
    }

    pub async fn release_voice(&self) -> WriteAcceptance {
        ptt_edge::cancel(&self.shared.writer, &host::release_voice())
    }

    pub async fn cancel_capture(&self) -> WriteAcceptance {
        let barge_in = self.shared.write_priority(&host::barge_in());
        let stop = ptt_edge::cancel(&self.shared.writer, &host::handsfree_stop());
        if barge_in == WriteAcceptance::Rejected || stop == WriteAcceptance::Rejected {
            WriteAcceptance::Rejected
        } else {
            WriteAcceptance::Accepted
        }
    }

    /// Stop the voice mid-sentence. The microphone, hands-free and the call stay as they are.
    pub async fn stop_speaking(&self) -> WriteAcceptance {
        self.shared.write_priority(&host::stop_speaking())
    }

    pub fn has_live_call(&self) -> bool {
        if self.shared.inner.lock().unwrap().call_id.is_some() {
            return true;
        }
        !matches!(
            self.shared.state_tx.borrow().state,
            SessionState::Idle | SessionState::Error
        )
    }

    pub async fn end_session(&self) -> WriteAcceptance {
        crate::teach::clear_all(&self.shared.app);
        self.shared.inner.lock().unwrap().mode = None;
        // Hang up as well as stop listening, so a call that is merely up does not linger.
        let hang_up = self.shared.cancel_call(&host::end_call());
        let stopped = self.cancel_capture().await;
        if hang_up == WriteAcceptance::Rejected {
            WriteAcceptance::Rejected
        } else {
            stopped
        }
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

    pub fn shutdown(&self) {
        {
            let mut inner = self.shared.inner.lock().unwrap();
            if inner.shutting_down {
                return;
            }
            inner.shutting_down = true;
        }
        crate::teach::clear_all(&self.shared.app);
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
                            let _ = service.publish_current_voice_session(&session, || {
                                shared.publish_auth(session.token.clone(), session.expires_at);
                            });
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
                shared
                    .inner
                    .lock()
                    .unwrap()
                    .call_started(message.realtime_session_id.clone());
                shared.records.record(call_record::started(&message));
            }
            VoiceInputToHost::RealtimeSessionEndedMessage(message) => {
                crate::teach::clear_all(&shared.app);
                shared
                    .inner
                    .lock()
                    .unwrap()
                    .call_ended(&message.realtime_session_id, &message.reason);
                shared.records.record(call_record::ended(&message));
            }
            // Status is read by the app from its own record: no Console page in the path, so it is
            // instant and the Console being busy, closed or slow cannot delay what the person hears.
            VoiceInputToHost::ToolCallMessage(message) if task_status::handles(&message.name) => {
                let shared = shared.clone();
                tauri::async_runtime::spawn(async move {
                    let output = task_status::answer(&shared.app, &message.arguments).await;
                    shared.write_normal(&host::tool_result(message.call_id, output));
                });
            }
            message @ (VoiceInputToHost::RealtimeTranscriptMessage(_)
            | VoiceInputToHost::NarrationMessage(_)
            | VoiceInputToHost::ToolCallMessage(_)) => {
                if let Some((event, payload)) = live_events::event(message) {
                    let _ = shared.app.emit_to("console", event, payload);
                }
            }
            VoiceInputToHost::RealtimeUsageMessage(message) => {
                shared.records.record(call_record::usage(&message));
            }
            VoiceInputToHost::UnheardSpeechMessage(_) => talk_cues::unheard(&shared.app),
            VoiceInputToHost::AwaitingReplyMessage(_) => talk_cues::awaiting_reply(),
        }
    }
    if !shared.inner.lock().unwrap().shutting_down && !state.saw_fatal && ready_tx.is_none() {
        shared.writer.mark_unhealthy();
        emit_voice_runtime_failure(&shared.app);
    }
}

/// What the rest of the app calls each situation the voice host can report. Hands-free keeps the
/// microphone open whatever the voice is doing, so it decides the mode over the state's own.
pub(super) fn session_for(
    state: VoiceInputState,
    hands_free: bool,
) -> (SessionState, Option<Mode>) {
    let (state, mode) = match state {
        VoiceInputState::Idle => (SessionState::Idle, None),
        VoiceInputState::Listening => (SessionState::PttCapture, Some(Mode::PushToTalk)),
        VoiceInputState::Arming => (SessionState::PttArming, Some(Mode::PushToTalk)),
        VoiceInputState::Locked => (SessionState::HandsfreeLocked, Some(Mode::HandsFree)),
        VoiceInputState::Speaking => (SessionState::Speaking, None),
        VoiceInputState::Thinking => (SessionState::Thinking, None),
        // A call that is up while nobody talks: keeps the call on screen between turns.
        VoiceInputState::Connected => (SessionState::OnCall, None),
        VoiceInputState::Error => (SessionState::Error, None),
    };
    (
        state,
        if hands_free {
            Some(Mode::HandsFree)
        } else {
            mode
        },
    )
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
    let (state, mode) = session_for(message.state, message.hands_free);
    if matches!(state, SessionState::Idle | SessionState::Error) {
        crate::teach::clear_all(&shared.app);
    }
    let was_hands_free = shared.state_tx.borrow().mode == Some(Mode::HandsFree);
    talk_cues::hands_free_changed(was_hands_free, mode == Some(Mode::HandsFree));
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

fn emit_voice_runtime_failure(app: &AppHandle) {
    crate::teach::clear_all(app);
    let _ = app.emit("exec:voice-input-runtime-failed", ());
}

#[cfg(test)]
#[path = "call_end_tests.rs"]
mod call_end_tests;
