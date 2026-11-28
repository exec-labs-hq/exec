//! Native voice-key admission, outside the OS callback and shared by every app window.

use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

use crate::hotkey::{self, VoiceKeyTracker};
use crate::ipc::{self, ErrorEvent};
use crate::permissions;
use crate::voice_cues;
use crate::voice_input::bridge::{VoiceInputBridge, WriteAcceptance};
use crate::{voice_settings, BridgeSlot};

/// Wire physical voice keys into deterministic commands:
/// Hold the chosen Option key to talk, press Command beside it for a hands-free call, Escape to end.
pub(crate) fn spawn_voice_key_source(
    app: AppHandle,
    slot: Arc<BridgeSlot>,
    tracker: Arc<Mutex<VoiceKeyTracker>>,
) {
    let slot_for_dictation = slot.clone();
    let ptt_down = {
        let app = app.clone();
        let slot = slot.clone();
        let tracker = tracker.clone();
        move || {
            tracing::debug!(target: "hotkey", "ptt down");
            // The microphone is the voice session's from here on; a take in flight is dropped.
            crate::voice_input::dictation::cancel(&app);
            if let Some(session) = slot.get("voice key") {
                on_ptt_down(&app, &session, &tracker);
            } else {
                voice_cues::play(voice_cues::VoiceCue::Error);
                ipc::emit_all(
                    &app,
                    ipc::EV_ERROR,
                    ErrorEvent {
                        kind: "voice_admission_failed".into(),
                        message: "Voice isn't ready yet. Try again in a moment.".into(),
                        fix_deeplink: None,
                        transient: true,
                    },
                );
            }
        }
    };
    let ptt_up = {
        let app = app.clone();
        let slot = slot.clone();
        let tracker = tracker.clone();
        move || {
            tracing::debug!(target: "hotkey", "ptt up");
            if let Some(session) = slot.get("voice key release") {
                on_ptt_up(&app, &session, &tracker);
            }
        }
    };
    let toggle = {
        let slot = slot.clone();
        let tracker = tracker.clone();
        move || {
            tracing::debug!(target: "hotkey", "hands-free toggle");
            if let Some(session) = slot.get("voice key hands-free") {
                // Only a hold that was admitted can switch; anything else is a stray Command press.
                if tracker.lock().unwrap().lock_in_hold() {
                    session.toggle_handsfree();
                }
            }
        }
    };
    let escape_app = app.clone();
    let escape = move || {
        tracing::debug!(target: "hotkey", "escape end");
        crate::voice_input::dictation::cancel(&escape_app);
        if let Some(session) = slot.get("escape") {
            {
                tracker.lock().unwrap().cancel();
            }
            crate::screen::ink::cancel(&escape_app);
            let s = session.clone();
            tauri::async_runtime::spawn(async move { s.end_session().await });
        } else {
            crate::screen::ink::cancel(&escape_app);
        }
    };
    // The person's key choice is shared with the tap, so a Settings change needs no restart.
    let hotkey_config = app
        .state::<Arc<voice_settings::VoiceSettingsState>>()
        .hotkey();
    voice_cues::warm_up();
    crate::voice_input::dictation::install(&app, slot_for_dictation);
    let dictate_app = app.clone();
    let dictate = move |gesture| crate::voice_input::dictation::on_gesture(&dictate_app, gesture);
    hotkey::spawn_fn_key_listener(hotkey_config, ptt_down, ptt_up, toggle, escape, dictate);
}

fn on_ptt_down(
    app: &AppHandle,
    session: &Arc<VoiceInputBridge>,
    tracker: &Arc<Mutex<VoiceKeyTracker>>,
) {
    // Before anything of this press is written, so a release held back for the last picture cannot cancel it.
    crate::screen::ink::on_ptt_down(app);
    let focused = crate::context::current_focused_app();
    let press = {
        let mut tracker = tracker.lock().unwrap();
        let Some(press) = tracker.begin(&focused) else {
            return;
        };
        press
    };
    activate(app, session, tracker, press);
}

fn activate(
    app: &AppHandle,
    session: &Arc<VoiceInputBridge>,
    tracker: &Arc<Mutex<VoiceKeyTracker>>,
    press: u64,
) {
    let app = app.clone();
    let s = session.clone();
    let tracker = tracker.clone();
    tauri::async_runtime::spawn(async move {
        let permission = voice_microphone_state().await;
        let Some(acceptance) = admit_press(
            &tracker,
            press,
            permission == permissions::PermissionState::Granted,
            || s.ptt_start(),
            || {},
            || {
                if s.spoken_replies() {
                    crate::screen::ink::on_ptt_started(&app);
                }
            },
        ) else {
            return;
        };
        match acceptance {
            Some(WriteAcceptance::Rejected) => {
                tracing::warn!(target: "hotkey", "voice could not start: runtime is unavailable");
                voice_cues::play(voice_cues::VoiceCue::Error);
                ipc::emit_all(
                    &app,
                    ipc::EV_ERROR,
                    ErrorEvent {
                        kind: "voice_admission_failed".into(),
                        message: "Voice couldn't start. Try again.".into(),
                        fix_deeplink: None,
                        transient: true,
                    },
                );
            }
            None => {
                report_microphone_permission(&app, permission);
            }
            _ => {}
        }
    });
}

fn on_ptt_up(
    app: &AppHandle,
    session: &Arc<VoiceInputBridge>,
    tracker: &Arc<Mutex<VoiceKeyTracker>>,
) {
    let stop = {
        let mut tracker = tracker.lock().unwrap();
        // A hold that switched to hands-free leaves the microphone open when the key is let go.
        let locked = tracker.take_locked();
        tracker.release() && !locked
    };
    // The release goes through the drawing layer, which holds it back only while a picture of a
    // drawing is being sent, so the voice has the picture before its question ends.
    let stopper = session.clone();
    crate::screen::ink::on_ptt_released(app, move || {
        if stop {
            stopper.ptt_stop();
        }
    });
}

/// Check the microphone grant at the Voice admission boundary.
///
/// This is deliberately separate from whether the Voice Input Host or an audio
/// device is healthy. A granted macOS permission cannot make a broken engine
/// healthy, and an engine failure cannot change the macOS permission row.
pub(crate) async fn voice_microphone_granted(app: &AppHandle) -> bool {
    report_microphone_permission(app, voice_microphone_state().await)
}

async fn voice_microphone_state() -> permissions::PermissionState {
    tauri::async_runtime::spawn_blocking(permissions::microphone_state)
        .await
        .unwrap_or(permissions::PermissionState::Unknown)
}

fn report_microphone_permission(app: &AppHandle, state: permissions::PermissionState) -> bool {
    match state {
        permissions::PermissionState::Granted => true,
        permissions::PermissionState::NotGranted => {
            tracing::warn!(target: "hotkey", "voice unavailable: microphone permission is not granted");
            voice_cues::play(voice_cues::VoiceCue::Error);
            ipc::emit_all(
                app,
                ipc::EV_ERROR,
                ErrorEvent {
                    kind: "microphone_permission".into(),
                    message: "Microphone access is not granted. Open Permissions to allow it."
                        .into(),
                    fix_deeplink: None,
                    transient: false,
                },
            );
            false
        }
        permissions::PermissionState::Unknown => {
            tracing::warn!(target: "hotkey", "voice unavailable: microphone permission could not be verified");
            voice_cues::play(voice_cues::VoiceCue::Error);
            ipc::emit_all(
                app,
                ipc::EV_ERROR,
                ErrorEvent {
                    kind: "microphone_permission".into(),
                    message:
                        "Exec couldn't verify microphone access. Open Permissions and try again."
                            .into(),
                    fix_deeplink: None,
                    transient: false,
                },
            );
            false
        }
    }
}

fn admit_press(
    tracker: &Mutex<VoiceKeyTracker>,
    press: u64,
    granted: bool,
    start: impl FnOnce() -> WriteAcceptance,
    after_lock: impl FnOnce(),
    start_ink: impl FnOnce(),
) -> Option<Option<WriteAcceptance>> {
    let acceptance = {
        let mut tracker = tracker.lock().unwrap();
        if !tracker.is_pending(press) {
            return None;
        }
        if tracker.complete(press, granted) {
            let acceptance = start();
            if acceptance == WriteAcceptance::Rejected {
                tracker.release();
            } else {
                start_ink();
            }
            Some(acceptance)
        } else {
            None
        }
    };
    after_lock();
    Some(acceptance)
}

#[cfg(test)]
#[path = "voice_keys_tests.rs"]
mod tests;
