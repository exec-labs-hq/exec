//! Reader loop and host snapshot translation for [`super::VoiceInputBridge`].

use std::io::{BufRead, BufReader};
use std::process::ChildStdout;
use std::sync::Arc;
use std::time::Instant;

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

use crate::ipc::{emit_all, ErrorEvent, EV_ERROR};
use crate::state::{Mode, SessionState};
use crate::voice_input::{call_record, dictation, history, talk_cues, task_status, wake};

use super::{
    auth_admission, call_end, decode_voice_input_line, host, live_events, session_for, Shared,
    VoiceInputToHost, VoiceSnapshotMessage, VOICE_INPUT_PROTOCOL_VERSION,
};

#[derive(Debug, PartialEq, Eq)]
pub(super) struct SnapshotEffects {
    pub cancel_dictation: bool,
    pub cancel_screen_surfaces: bool,
    pub retire_drawing_before: Option<Instant>,
}

#[derive(Default)]
pub(super) struct ReaderState {
    last_muted: Option<bool>,
    last_error: Option<String>,
    saw_fatal: bool,
    turn_reply_cutoff: Option<Instant>,
    voice_history: history::capture::Sessions,
}

impl ReaderState {
    pub(super) fn update_screen_turn(
        &mut self,
        state: SessionState,
        now: Instant,
    ) -> Option<Instant> {
        if matches!(
            state,
            SessionState::Thinking | SessionState::Speaking | SessionState::Acting
        ) {
            self.turn_reply_cutoff.get_or_insert(now);
            None
        } else {
            self.turn_reply_cutoff.take()
        }
    }

    pub(super) fn observe_session(&mut self, state: SessionState, now: Instant) -> SnapshotEffects {
        SnapshotEffects {
            cancel_dictation: state != SessionState::Idle,
            cancel_screen_surfaces: call_end::cancels_ink_on_snapshot(state),
            retire_drawing_before: self.update_screen_turn(state, now),
        }
    }
}

pub(super) fn reader_main(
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
        let Ok(message) = decode_voice_input_line(&line) else {
            tracing::warn!(target: "voice-input", bytes = line.len(), "dropped invalid frame");
            continue;
        };
        match message {
            VoiceInputToHost::ReadyMessage(m) => {
                let Some(tx) = ready_tx.take() else {
                    tracing::warn!(target: "voice-input", "duplicate ready ignored");
                    continue;
                };
                if m.v != i64::from(VOICE_INPUT_PROTOCOL_VERSION) {
                    let _ = tx.send(Err(format!(
                        "Voice Input Host protocol version mismatch: host {VOICE_INPUT_PROTOCOL_VERSION}, child {}",
                        m.v
                    )));
                    return;
                }
                let _ = shared.ready.set(super::ReadyInfo {
                    voice_ok: m.voice_ok,
                    engine_ok: m.engine_ok,
                    realtime_model: m.realtime_model,
                });
                let _ = tx.send(Ok(()));
            }
            VoiceInputToHost::FatalMessage(m) => {
                state.saw_fatal = true;
                if let Some(tx) = ready_tx.take() {
                    let _ = tx.send(Err(m.message));
                    return;
                }
                shared.writer.mark_unhealthy();
                emit_voice_runtime_failure(&shared.app);
            }
            _ if ready_tx.is_some() => {
                tracing::warn!(target: "voice-input", "ignored pre-ready frame");
            }
            VoiceInputToHost::AuthTokenRequiredMessage(m) => {
                let Some(service) = shared.app.try_state::<Arc<crate::auth::AuthService>>() else {
                    continue;
                };
                let service = service.inner().clone();
                let shared = shared.clone();
                tauri::async_runtime::spawn(async move {
                    crate::oss::refresh_session_if_rotated(&shared.app).await;
                    match crate::auth::ensure_or_request_refresh(
                        &shared.app,
                        &service,
                        m.min_validity_seconds.max(0),
                    )
                    .await
                    {
                        Ok(Some(s)) => {
                            let _ = service.publish_current_voice_session(&s, || {
                                shared.publish_auth(s.token.clone(), s.expires_at);
                            });
                        }
                        Ok(None) => auth_admission::clear_auth(&shared.writer),
                        Err(_) => {
                            tracing::warn!(target: "voice-input", "auth token request failed")
                        }
                    }
                });
            }
            VoiceInputToHost::VoiceSnapshotMessage(m) => apply_snapshot(shared, m, &mut state),
            VoiceInputToHost::LevelMessage(m) => live_events::emit_level(&shared.app, m.v),
            VoiceInputToHost::RealtimeSessionStartedMessage(m) => {
                shared
                    .inner
                    .lock()
                    .unwrap()
                    .call_started(m.realtime_session_id.clone());
                shared.records.record(call_record::started(&m));
                state.voice_history.started(
                    &shared.app,
                    shared.records.transcript_owner(&m.realtime_session_id),
                    &m,
                );
            }
            VoiceInputToHost::RealtimeSessionEndedMessage(m) => {
                call_end::clear_screen_surfaces(&shared.app);
                shared
                    .inner
                    .lock()
                    .unwrap()
                    .call_ended(&m.realtime_session_id, &m.reason);
                shared.records.record(call_record::ended(&m));
                state
                    .voice_history
                    .ended(&shared.app, &m.realtime_session_id, m.ended_at);
            }
            VoiceInputToHost::ToolCallMessage(m) if task_status::handles(&m.name) => {
                let shared = shared.clone();
                tauri::async_runtime::spawn(async move {
                    let output = task_status::answer(&shared.app, &m.arguments).await;
                    shared.write_normal(&host::tool_result(m.call_id, output));
                });
            }
            message @ (VoiceInputToHost::RealtimeTranscriptMessage(_)
            | VoiceInputToHost::LiveCaptionMessage(_)
            | VoiceInputToHost::NarrationMessage(_)
            | VoiceInputToHost::ToolCallMessage(_)) => {
                match &message {
                    VoiceInputToHost::RealtimeTranscriptMessage(transcript) => {
                        state.voice_history.transcript(&shared.app, transcript);
                    }
                    VoiceInputToHost::LiveCaptionMessage(caption) => {
                        state.voice_history.caption(caption)
                    }
                    _ => {}
                }
                if let Some((ev, payload)) =
                    live_events::event(message, || crate::screen::ink::take_drawing(&shared.app))
                {
                    let _ = shared.app.emit_to("console", ev, payload);
                }
            }
            VoiceInputToHost::RealtimeUsageMessage(m) => {
                shared.records.record(call_record::usage(&m))
            }
            VoiceInputToHost::WakeStatusMessage(m) => wake::on_status(&shared.app, &m.state),
            VoiceInputToHost::WakeDetectedMessage(_) => wake::on_detected(&shared.app),
            VoiceInputToHost::UnheardSpeechMessage(_) => talk_cues::unheard(&shared.app),
            VoiceInputToHost::AwaitingReplyMessage(_) => talk_cues::awaiting_reply(),
            m @ (VoiceInputToHost::DictationResultMessage(_)
            | VoiceInputToHost::DictationFailedMessage(_)) => {
                dictation::on_host_message(&shared.app, m)
            }
        }
    }
    state
        .voice_history
        .disconnected(&shared.app, chrono::Utc::now().timestamp_millis());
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
    let fresh_error = reader.last_error != message.error && message.error.is_some();
    if let (true, Some(error)) = (fresh_error, &message.error) {
        let payload = ErrorEvent {
            kind: "voice".into(),
            message: error.clone(),
            fix_deeplink: None,
            transient: true,
        };
        emit_all(&shared.app, EV_ERROR, payload);
    }
    reader.last_error.clone_from(&message.error);
    let (state, mode) = session_for(message.state, message.hands_free);
    let (was_state, was_hf) = {
        let cur = shared.state_tx.borrow();
        (cur.state, cur.mode == Some(Mode::HandsFree))
    };
    let is_hf = mode == Some(Mode::HandsFree);
    let effects = reader.observe_session(state, Instant::now());
    if effects.cancel_dictation {
        dictation::cancel(&shared.app);
    }
    if effects.cancel_screen_surfaces {
        call_end::clear_screen_surfaces(&shared.app);
    }
    if let Some(cutoff) = effects.retire_drawing_before {
        crate::screen::ink::retire_replied_drawing(&shared.app, cutoff);
    }
    talk_cues::snapshot_cues(was_state, state, was_hf, is_hf, fresh_error);
    let conv_id = (state != SessionState::Idle)
        .then_some(message.conversation_id)
        .flatten();
    shared.broadcast(state, mode, conv_id);
}

pub(super) fn emit_voice_runtime_failure(app: &AppHandle) {
    call_end::clear_screen_surfaces(app);
    wake::on_host_gone(app);
    let _ = app.emit("exec:voice-input-runtime-failed", ());
}

#[cfg(test)]
#[path = "reader_tests.rs"]
mod tests;
