//! Console-only onboarding commands for live dictation, push-to-talk, and hands-free practice.
//!
//! Global voice keys remain paused throughout onboarding so external apps, wake words, and OS
//! shortcuts stay isolated. Only the Console's onboarding screen may drive these scoped gestures,
//! and leaving a step or locking voice tears any active capture down immediately.

use std::future::Future;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, State, Webview};

use super::bridge::WriteAcceptance;
use super::dictation::{self, OnboardingDictationGesture};
use super::guard::console_only;
use crate::voice_settings::{VoicePreferences, VoiceSettingsState};
use crate::BridgeSlot;

#[path = "onboarding_state.rs"]
mod state;
pub use state::OnboardingVoiceState;
pub(in crate::voice_input) use state::{Start, StartVerdict};
#[path = "onboarding_context.rs"]
mod context;
use context::refuse;
pub use context::BoundedPracticeImage;
use context::{check_start_gate, live_model_override, send_practice_image};
pub(crate) const ONBOARDING_CONVERSATION_ID: &str = "onboarding-voice";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OnboardingVoiceGesture {
    PttDown,
    PttUp,
    HandsfreeLock,
    ScreenContext,
    End,
    Leave,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingGestureResult {
    pub accepted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screen_context_shared: Option<bool>,
}

impl OnboardingGestureResult {
    const fn ok() -> Self {
        Self {
            accepted: true,
            reason: None,
            screen_context_shared: None,
        }
    }

    const fn refused(reason: &'static str) -> Self {
        Self {
            accepted: false,
            reason: Some(reason),
            screen_context_shared: None,
        }
    }
}

pub(crate) fn clear_call_state<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<OnboardingVoiceState>() {
        state.clear_call();
    }
}

pub(crate) fn reset<R: Runtime>(app: &AppHandle<R>) {
    let was_bound = app
        .try_state::<OnboardingVoiceState>()
        .is_some_and(|state| state.reset());
    if !was_bound {
        return;
    }
    if let Some(slot) = app.try_state::<Arc<BridgeSlot>>() {
        if let Some(bridge) = slot.ready_voice() {
            tauri::async_runtime::spawn(async move {
                let _ = bridge.end_session().await;
                let _ = bridge
                    .unbind_conversation(ONBOARDING_CONVERSATION_ID.to_string())
                    .await;
            });
        }
    }
}

pub(crate) async fn reset_async<R: Runtime>(app: &AppHandle<R>) {
    let was_bound = app
        .try_state::<OnboardingVoiceState>()
        .is_some_and(|state| state.reset());
    if !was_bound {
        return;
    }
    if let Some(slot) = app.try_state::<Arc<BridgeSlot>>() {
        if let Some(bridge) = slot.ready_voice() {
            let _ = bridge.end_session().await;
            let _ = bridge
                .unbind_conversation(ONBOARDING_CONVERSATION_ID.to_string())
                .await;
        }
    }
}

pub(super) async fn run_dictation_gesture<F, Fut>(
    state: &OnboardingVoiceState,
    gesture: OnboardingDictationGesture,
    gate: F,
    send: impl FnOnce(OnboardingDictationGesture) -> bool,
) -> OnboardingGestureResult
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<VoicePreferences, OnboardingGestureResult>>,
{
    let epoch = state.reserve_dictation();
    let down_epoch = if matches!(gesture, OnboardingDictationGesture::Down) {
        if let Err(refused) = gate().await {
            return refused;
        }
        Some(epoch)
    } else {
        None
    };
    match state.dispatch_dictation(down_epoch, || send(gesture)) {
        Ok(true) => OnboardingGestureResult::ok(),
        Ok(false) => refuse(gesture, "unavailable", "unavailable"),
        Err(()) => refuse(gesture, "unavailable", "superseded"),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn onboarding_dictation_gesture<R: Runtime>(
    webview: Webview<R>,
    voice_settings: State<'_, Arc<VoiceSettingsState>>,
    state: State<'_, OnboardingVoiceState>,
    gesture: OnboardingDictationGesture,
) -> Result<OnboardingGestureResult, String> {
    console_only(&webview)?;
    let app = webview.app_handle();
    Ok(run_dictation_gesture(
        &state,
        gesture,
        || check_start_gate(app, &voice_settings, true, gesture),
        |g| dictation::on_onboarding_gesture(app, g),
    )
    .await)
}

pub(super) async fn run_voice_start_gesture<F, Fut>(
    state: &OnboardingVoiceState,
    gesture: OnboardingVoiceGesture,
    gate: F,
    bind_and_start: impl FnOnce(VoicePreferences, &OnboardingVoiceState, u64) -> StartVerdict,
) -> OnboardingGestureResult
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<VoicePreferences, OnboardingGestureResult>>,
{
    let token = state.reserve_start();
    let prefs = match gate().await {
        Ok(prefs) => prefs,
        Err(refused) => return refused,
    };
    match bind_and_start(prefs, state, token) {
        StartVerdict::Started | StartVerdict::Absorbed => OnboardingGestureResult::ok(),
        StartVerdict::Superseded => refuse(gesture, "unavailable", "superseded"),
        StartVerdict::Unavailable => refuse(gesture, "unavailable", "unavailable"),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn onboarding_voice_gesture<R: Runtime>(
    webview: Webview<R>,
    slot: State<'_, Arc<BridgeSlot>>,
    voice_settings: State<'_, Arc<VoiceSettingsState>>,
    state: State<'_, OnboardingVoiceState>,
    gesture: OnboardingVoiceGesture,
    screen_image: Option<BoundedPracticeImage>,
) -> Result<OnboardingGestureResult, String> {
    console_only(&webview)?;
    let app = webview.app_handle();
    match gesture {
        OnboardingVoiceGesture::PttDown | OnboardingVoiceGesture::HandsfreeLock => {
            Ok(run_voice_start_gesture(
                &state,
                gesture,
                || check_start_gate(app, &voice_settings, false, gesture),
                |prefs, state, token| {
                    let Some(bridge) = slot.get("onboarding voice") else {
                        return StartVerdict::Unavailable;
                    };
                    dictation::reset_for_runtime(app);
                    state.start(
                        token,
                        gesture == OnboardingVoiceGesture::HandsfreeLock,
                        || {
                            bridge.bind_onboarding(live_model_override(), prefs.voice)
                                != WriteAcceptance::Rejected
                        },
                        |kind| {
                            let accepted = match kind {
                                Start::Hold => bridge.onboarding_ptt_start(),
                                Start::HandsFree | Start::Upgrade => {
                                    bridge.onboarding_lock_handsfree()
                                }
                            };
                            if accepted == WriteAcceptance::Rejected && kind == Start::Upgrade {
                                let _ = bridge.ptt_stop();
                            }
                            accepted != WriteAcceptance::Rejected
                        },
                    )
                },
            )
            .await)
        }
        OnboardingVoiceGesture::PttUp => {
            let has_image = screen_image.is_some();
            let outcome = state.finish_hold(|| {
                let Some(bridge) = slot.ready_voice() else {
                    return Err("unavailable");
                };
                let img_res = if has_image {
                    send_practice_image(app, &voice_settings, &bridge, screen_image)
                } else {
                    Ok(())
                };
                if bridge.ptt_stop() == WriteAcceptance::Rejected {
                    return Err("unavailable");
                }
                img_res
            });
            Ok(match (has_image, outcome) {
                (true, Some(Ok(()))) => OnboardingGestureResult {
                    screen_context_shared: Some(true),
                    ..OnboardingGestureResult::ok()
                },
                (true, Some(Err(code))) => refuse(gesture, "unavailable", code),
                _ => OnboardingGestureResult::ok(),
            })
        }
        OnboardingVoiceGesture::ScreenContext => {
            let outcome = state.with_active_call(|| {
                let Some(bridge) = slot.ready_voice().filter(|b| b.handsfree_active()) else {
                    return Err("unavailable");
                };
                send_practice_image(app, &voice_settings, &bridge, screen_image)
            });
            Ok(match outcome {
                Some(Ok(())) => OnboardingGestureResult::ok(),
                Some(Err(code)) => refuse(gesture, "unavailable", code),
                None => refuse(gesture, "unavailable", "unavailable"),
            })
        }
        OnboardingVoiceGesture::End => {
            state.clear_call();
            if let Some(bridge) = slot.get("onboarding voice end") {
                let _ = bridge.end_session().await;
            }
            Ok(OnboardingGestureResult::ok())
        }
        OnboardingVoiceGesture::Leave => {
            if state.reset() {
                if let Some(bridge) = slot.ready_voice() {
                    let _ = bridge.end_session().await;
                    let _ = bridge
                        .unbind_conversation(ONBOARDING_CONVERSATION_ID.into())
                        .await;
                }
            }
            Ok(OnboardingGestureResult::ok())
        }
    }
}

#[cfg(test)]
#[path = "onboarding_tests.rs"]
mod tests;
