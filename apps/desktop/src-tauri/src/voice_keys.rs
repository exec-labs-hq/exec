//! Native voice-key admission, outside the OS callback and shared by every app window.

use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};
use tokio::sync::watch;

use crate::context::FocusedApp;
use crate::hotkey::{self, VoiceKeyTracker};
use crate::ipc::{self, ErrorEvent};
use crate::permissions;
use crate::voice_cues::{self, VoiceCue};
use crate::voice_input::bridge::{VoiceInputBridge, WriteAcceptance};
use crate::{monotonic_millis, voice_settings, BridgeSlot};

/// Wire physical voice keys into deterministic commands:
/// Hold the chosen pair to talk, double-tap it for a hands-free call, Escape to end.
pub(crate) fn spawn_voice_key_source(
    app: AppHandle,
    slot: Arc<BridgeSlot>,
    tracker: Arc<Mutex<VoiceKeyTracker>>,
    focus_rx: watch::Receiver<Option<FocusedApp>>,
) {
    let ptt_down = {
        let app = app.clone();
        let slot = slot.clone();
        let tracker = tracker.clone();
        let focus_rx = focus_rx.clone();
        move || {
            eprintln!("[hotkey] ptt down");
            if let Some(session) = slot.get("voice key") {
                on_ptt_down(&app, &session, &tracker, &focus_rx);
            }
        }
    };
    let ptt_up = {
        let app = app.clone();
        let slot = slot.clone();
        let tracker = tracker.clone();
        let focus_rx = focus_rx.clone();
        move || {
            eprintln!("[hotkey] ptt up");
            if let Some(session) = slot.get("voice key release") {
                on_ptt_up(&app, &session, &tracker, &focus_rx);
            }
        }
    };
    let escape = move || {
        eprintln!("[hotkey] escape end");
        if let Some(session) = slot.get("escape") {
            {
                tracker.lock().unwrap().cancel();
            }
            let s = session.clone();
            tauri::async_runtime::spawn(async move { s.end_session().await });
        }
    };
    // The person's key choice is shared with the tap, so a Settings change needs no restart.
    let hotkey_config = app
        .state::<Arc<voice_settings::VoiceSettingsState>>()
        .hotkey();
    voice_cues::warm_up();
    hotkey::spawn_fn_key_listener(hotkey_config, ptt_down, ptt_up, escape);
}

fn on_ptt_down(
    app: &AppHandle,
    session: &Arc<VoiceInputBridge>,
    tracker: &Arc<Mutex<VoiceKeyTracker>>,
    focus_rx: &watch::Receiver<Option<FocusedApp>>,
) {
    let press = {
        let mut tracker = tracker.lock().unwrap();
        let Some(press) = tracker.begin(&focus_rx.borrow()) else {
            return;
        };
        tracker.key_down(
            app.state::<Arc<voice_settings::VoiceSettingsState>>()
                .hotkey()
                .keys(),
            monotonic_millis(),
        );
        press
    };
    activate(app, session, tracker, press, false);
}

fn activate(
    app: &AppHandle,
    session: &Arc<VoiceInputBridge>,
    tracker: &Arc<Mutex<VoiceKeyTracker>>,
    press: u64,
    hands_free: bool,
) {
    let app = app.clone();
    let s = session.clone();
    let tracker = tracker.clone();
    tauri::async_runtime::spawn(async move {
        let permission = voice_microphone_state().await;
        let acceptance = {
            let mut tracker = tracker.lock().unwrap();
            if !tracker.is_pending(press) {
                return;
            }
            if tracker.complete(press, permission == permissions::PermissionState::Granted) {
                let acceptance = if hands_free {
                    tracker.release();
                    s.toggle_handsfree()
                } else {
                    s.ptt_start()
                };
                if acceptance == WriteAcceptance::Rejected {
                    tracker.release();
                } else if !hands_free {
                    play_cue(&s, VoiceCue::Start);
                }
                Some(acceptance)
            } else {
                None
            }
        };
        match acceptance {
            Some(WriteAcceptance::Rejected) => {
                eprintln!("[hotkey] voice could not start: runtime is unavailable");
                ipc::emit_all(
                    &app,
                    ipc::EV_ERROR,
                    ErrorEvent {
                        kind: "voice".into(),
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

/// A cue says "voice is listening" or "voice stopped", so it stays silent while voice is snoozed.
fn play_cue(session: &VoiceInputBridge, cue: VoiceCue) {
    if !session.is_snoozed() {
        voice_cues::play(cue);
    }
}

fn on_ptt_up(
    app: &AppHandle,
    session: &Arc<VoiceInputBridge>,
    tracker: &Arc<Mutex<VoiceKeyTracker>>,
    focus_rx: &watch::Receiver<Option<FocusedApp>>,
) {
    let toggle = {
        let mut tracker = tracker.lock().unwrap();
        let twice = tracker.key_up(monotonic_millis());
        if tracker.release() {
            session.ptt_stop();
            play_cue(session, VoiceCue::Stop);
        }
        if twice {
            tracker.begin(&focus_rx.borrow())
        } else {
            None
        }
    };
    if let Some(press) = toggle {
        activate(app, session, tracker, press, true);
    }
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
            eprintln!("[hotkey] voice unavailable: microphone permission is not granted");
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
            eprintln!("[hotkey] voice unavailable: microphone permission could not be verified");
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
