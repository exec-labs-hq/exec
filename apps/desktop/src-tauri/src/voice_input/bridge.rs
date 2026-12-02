//! Supervise the Voice Input Host and translate its narrow NDJSON contract.
//!
//! This bridge deliberately has no coding-session, tool, worker, provider, or
//! approval API.  Harness Host owns those responsibilities.  Voice Input Host
//! owns only audio capture and final user transcripts.

use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use exec_fatal_record::FatalRecorder;
use tauri::{AppHandle, Manager};
use tokio::sync::{oneshot, watch};

use crate::ipc::{emit_all, EV_STATE_CHANGED};
pub use crate::ndjson::WriteAcceptance;
use crate::ndjson::{NdjsonWriter, OutboundFrame, WriterLimits};
use crate::state::{AppState, Mode, SessionState};

use super::call_record::CallRecorder;
use super::protocol::host;
use super::protocol::*;
use super::runtime_paths::resolve_voice_input_launch;
use super::shutdown::{kill_process_tree, wait_or_kill_child};
#[path = "auth_admission.rs"]
mod auth_admission;
#[path = "call_end.rs"]
mod call_end;
#[path = "bridge_dictation.rs"]
mod dictation_commands;
pub(super) use call_end::session_for;
#[path = "live_events.rs"]
mod live_events;
#[path = "bridge/onboarding.rs"]
mod onboarding;
#[path = "process_watch.rs"]
mod process_watch;
#[path = "ptt_edge.rs"]
mod ptt_edge;
mod reader;
use reader::emit_voice_runtime_failure;
#[path = "bridge_status.rs"]
mod status;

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
        self.after_command(message, self.writer.priority(frame(message)), false)
    }

    fn write_normal(&self, message: &HostToVoiceInput) -> WriteAcceptance {
        self.after_command(message, self.writer.normal(frame(message)), false)
    }

    fn cancel_call(&self, message: &HostToVoiceInput) -> WriteAcceptance {
        let hands_free = self.state_tx.borrow().mode == Some(Mode::HandsFree);
        self.after_command(message, ptt_edge::cancel(&self.writer, message), hands_free)
    }

    fn write_capture(&self, message: &HostToVoiceInput) -> WriteAcceptance {
        let accepted = self.writer.coalesced(CoalescedKey::Capture, frame(message));
        self.after_command(message, accepted, false)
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
}

mod start_gate;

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
        if let Some(ep) = exec_domain::cloud_api::oss_endpoint::resolve_endpoint_file_path(
            app.path().app_data_dir().ok().as_deref(),
        ) {
            command.env("EXEC_OSS_API_ENDPOINT_FILE", ep);
        }
        if let Some(recorder) = app.try_state::<Arc<FatalRecorder>>() {
            if let Some(dir) = recorder.event_directory() {
                command.env("EXEC_DIAGNOSTICS_DIR", dir);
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
        process_watch::spawn_writer_watchdog(&shared);
        process_watch::forward_diagnostics(stderr);

        let (ready_tx, ready_rx) = oneshot::channel();
        {
            let shared = shared.clone();
            std::thread::spawn(move || reader::reader_main(&shared, stdout, ready_tx));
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
    pub fn update_auth(&self, token: String, expires_at: i64, _generation: u64) {
        self.shared.publish_auth(token, expires_at);
    }

    pub fn clear_auth(&self) {
        call_end::clear_screen_surfaces(&self.shared.app);
        auth_admission::clear_auth(&self.shared.writer);
        self.shared
            .after_command(&host::auth_cleared(), WriteAcceptance::Accepted, false);
    }
    pub fn wake_tap(&self) -> WriteAcceptance {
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
        if !call_end::should_send_handsfree_toggle(self.handsfree_active(), || {
            self.shared.snoozed("hands-free toggle")
        }) {
            return WriteAcceptance::Accepted;
        }
        self.shared.cancel_call(&host::handsfree_toggle())
    }

    pub fn lock_handsfree(&self) -> WriteAcceptance {
        if self.shared.snoozed("hands-free capture") {
            return WriteAcceptance::Accepted;
        }
        self.shared.inner.lock().unwrap().mode = Some(Mode::HandsFree);
        self.shared.write_capture(&host::handsfree_start())
    }

    /// `None` binds a spoken call that is not tied to a chat (the Tasks destination).
    pub fn bind_conversation(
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
    pub fn set_spoken_replies(&self, enabled: bool) -> WriteAcceptance {
        self.shared.write_normal(&host::set_spoken_replies(enabled))
    }

    /// Listen for the wake phrase, or stop. The host listens only while it is also signed in.
    pub fn set_wake_listening(&self, enabled: bool) -> WriteAcceptance {
        self.shared.write_normal(&host::set_wake_listening(enabled))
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

    /// Show the live voice the screenshot the person drew on. It goes in the priority lane, in order
    /// with the key release that follows it, so the voice has the picture before its question ends.
    pub fn screen_image(&self, jpeg_base64: String) -> WriteAcceptance {
        match host::screen_image(jpeg_base64) {
            // Enqueue only. The screen capture caller holds its epoch lock while sending.
            Some(message) => self.shared.writer.priority(frame(&message)),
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

    pub async fn end_session(&self) -> WriteAcceptance {
        call_end::clear_screen_surfaces(&self.shared.app);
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
        call_end::clear_screen_surfaces(&self.shared.app);
        self.shared.write_priority(&host::shutdown());
        self.shared.writer.begin_close();
        if !self.shared.writer.wait_closed(SHUTDOWN_GRACE) {
            tracing::warn!(target: "voice-input", timeout_ms = SHUTDOWN_GRACE.as_millis() as u64, "writer did not close within grace period");
        }
        if let Some(child) = self.shared.child.lock().unwrap().take() {
            wait_or_kill_child(child, SHUTDOWN_GRACE);
        }
    }
}

impl Drop for VoiceInputBridge {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
#[path = "call_end_tests.rs"]
mod call_end_tests;
