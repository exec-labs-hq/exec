//! Voice action admission and recovery after a native tray click.
use super::{Action, VoiceMenu, VoiceTray};
use crate::auth::{self, AuthService, NativeSession};
use crate::state::AppState;
use crate::voice_input::bridge::{VoiceInputBridge, WriteAcceptance};
use crate::voice_keys::voice_microphone_granted;
use crate::voice_settings::VoiceSettingsState;
use crate::{recover_voice_input_service, show_exec_console_window};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

pub(super) fn click(app: &AppHandle, action: Action) {
    let Some(tray) = app.try_state::<Arc<VoiceTray>>() else {
        return;
    };
    let tray = tray.inner().clone();
    if tray.pending.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _pending = Pending(&tray.pending);
        execute(&app, &tray, action).await;
    });
}

struct Pending<'a>(&'a AtomicBool);

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

async fn execute(app: &AppHandle, tray: &VoiceTray, action: Action) {
    if action == Action::Retry {
        let unlocked = app
            .try_state::<Arc<VoiceSettingsState>>()
            .is_some_and(|s| s.voice_unlocked());
        let can_retry = unlocked
            && tray.slot.ready_voice().is_none_or(|bridge| {
                let snapshot = bridge.state_rx().borrow().clone();
                VoiceMenu::from_bridge(&bridge, &snapshot).allows(Action::Retry)
            });
        if can_retry {
            recover_voice_input_service(app.clone(), tray.slot.clone());
        }
        return;
    }
    let Some(bridge) = tray.slot.ready_voice() else {
        return;
    };
    let mut snapshots = bridge.state_rx();
    let snapshot = snapshots.borrow_and_update().clone();
    let call = bridge.voice_call_id();
    if !VoiceMenu::from_bridge(&bridge, &snapshot).allows(action) {
        return;
    }
    let same_target = |current: &AppState| {
        snapshot.session_id == current.session_id
            && call == bridge.voice_call_id()
            && VoiceMenu::from_bridge(&bridge, current).allows(action)
            && tray
                .slot
                .ready_voice()
                .is_some_and(|latest| Arc::ptr_eq(&latest, &bridge))
    };
    let result = if action.starts_capture() {
        if crate::oss::is_gemini_unconfigured(app) {
            crate::oss::notify_voice_not_configured(app);
            return;
        }
        let Some((auth, epoch, expected)) = allow_start(app).await else {
            return;
        };
        let current = snapshots.borrow_and_update().clone();
        if !same_target(&current) || auth.transition_epoch() != epoch {
            return;
        }
        if bridge.voice_is_snoozed() {
            tell(app, "Voice is snoozed. Try again when it resumes.");
            return;
        }
        let Some(destination) = destination_for(app, &bridge, action) else {
            return;
        };
        let Ok(Some(accepted)) = auth.publish_current_voice_session(&expected, || {
            let current = snapshots.borrow_and_update().clone();
            if auth.transition_epoch() != epoch || !same_target(&current) {
                return None;
            }
            let binding = match destination {
                Destination::Current => WriteAcceptance::Accepted,
                Destination::EnableSpokenReplies => bridge.set_spoken_replies(true),
                Destination::Tasks { model, voice } => {
                    bridge.bind_conversation(None, model, voice, true)
                }
            };
            if binding == WriteAcceptance::Rejected {
                return Some(binding);
            }
            let current = snapshots.borrow_and_update().clone();
            if !same_target(&current) {
                return None;
            }
            Some(if action == Action::Record {
                bridge.wake_tap()
            } else {
                bridge.lock_handsfree()
            })
        }) else {
            return;
        };
        accepted
    } else {
        let current = snapshots.borrow_and_update().clone();
        if !same_target(&current) {
            return;
        }
        match action {
            Action::Send => bridge.ptt_stop(),
            Action::EndCall => bridge.end_session().await,
            _ => return,
        }
    };
    if result == WriteAcceptance::Rejected {
        tell(app, "Voice couldn't complete this action. Try again.");
    } else {
        // The writer acknowledges admission before the host publishes its new state.
        let _ = tokio::time::timeout(Duration::from_millis(1500), snapshots.changed()).await;
    }
}

pub(super) async fn open_console(app: &AppHandle) {
    let auth = app
        .try_state::<Arc<AuthService>>()
        .map(|state| state.inner().clone());
    if let Some(auth) = auth.filter(|auth| auth.current_user_id().is_none()) {
        reveal_sign_in(app, auth.transition_epoch()).await;
    } else {
        show_exec_console_window(app, None, true);
    }
}

async fn reveal_sign_in(app: &AppHandle, epoch: u64) {
    if crate::qa::isolated() {
        return;
    }
    let app = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        use auth::window::RevealOutcome::*;
        match auth::window::reveal_signed_out_for_epoch(&app, epoch, false) {
            Failed => {
                show_exec_console_window(&app, None, true);
            }
            Superseded
                if app
                    .try_state::<Arc<AuthService>>()
                    .is_some_and(|auth| auth.current_user_id().is_some()) =>
            {
                show_exec_console_window(&app, None, true);
            }
            _ => {}
        }
    })
    .await;
}

enum Destination {
    Current,
    EnableSpokenReplies,
    Tasks {
        model: Option<String>,
        voice: Option<String>,
    },
}

fn destination_for(
    app: &AppHandle,
    bridge: &VoiceInputBridge,
    action: Action,
) -> Option<Destination> {
    let settings = app.try_state::<Arc<VoiceSettingsState>>()?;
    let preferences = settings.get();
    if action == Action::StartCall && !preferences.spoken_replies {
        show_exec_console_window(app, Some("voice".into()), true);
        tell(
            app,
            "Turn on spoken replies in Voice Settings to start a call.",
        );
        return None;
    }
    if bridge.has_voice_destination() {
        return Some(if action == Action::StartCall && !bridge.spoken_replies() {
            Destination::EnableSpokenReplies
        } else {
            Destination::Current
        });
    }
    if !preferences.spoken_replies {
        show_exec_console_window(app, None, true);
        tell(app, "Open a chat in Console before recording a prompt.");
        return None;
    }
    Some(Destination::Tasks {
        model: crate::non_empty_env("EXEC_LIVE_MODEL"),
        voice: preferences.voice,
    })
}

async fn allow_start(app: &AppHandle) -> Option<(Arc<AuthService>, u64, NativeSession)> {
    if !app
        .try_state::<Arc<VoiceSettingsState>>()
        .is_some_and(|s| s.voice_unlocked())
    {
        show_exec_console_window(app, None, true);
        return None;
    }
    let auth = app.try_state::<Arc<AuthService>>()?.inner().clone();
    let epoch = auth.transition_epoch();
    let expected = match auth.ensure(0).await {
        Ok(expected) => expected,
        Err(error) if error == "signed_out" => {
            reveal_sign_in(app, epoch).await;
            return None;
        }
        Err(_) => {
            tell(
                app,
                "Your session is still connecting. Open Console if this persists.",
            );
            return None;
        }
    };
    if !voice_microphone_granted(app).await {
        show_exec_console_window(app, Some("perms".to_owned()), true);
        return None;
    }
    (auth.transition_epoch() == epoch).then_some((auth, epoch, expected))
}

fn tell(app: &AppHandle, message: &str) {
    app.dialog()
        .message(message)
        .title("Exec Voice")
        .show(|_| {});
}
