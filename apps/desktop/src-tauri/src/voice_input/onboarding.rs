//! Console-only onboarding commands for live dictation, push-to-talk, and hands-free practice.
//!
//! Global voice keys remain paused throughout onboarding so external apps, wake words, and OS
//! shortcuts stay isolated. Only the Console's onboarding screen may drive these scoped gestures,
//! and leaving a step or locking voice tears any active capture down immediately.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, State, Webview};

use super::bridge::WriteAcceptance;
use super::dictation::{self, OnboardingDictationGesture};
use super::guard::console_only;
use crate::permissions::{self, PermissionState};
use crate::voice_settings::VoiceSettingsState;
use crate::BridgeSlot;

#[path = "onboarding_state.rs"]
mod state;
pub use state::OnboardingVoiceState;
pub(crate) const ONBOARDING_CONVERSATION_ID: &str = "onboarding-voice";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OnboardingVoiceGesture {
    PttDown,
    PttUp,
    HandsfreeLock,
    End,
    Leave,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingGestureResult {
    pub accepted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
}

impl OnboardingGestureResult {
    const fn ok() -> Self {
        Self {
            accepted: true,
            reason: None,
        }
    }

    const fn refused(reason: &'static str) -> Self {
        Self {
            accepted: false,
            reason: Some(reason),
        }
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

fn signed_in<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Arc<crate::auth::AuthService>>()
        .is_some_and(|auth| auth.current_user_id().is_some())
}

async fn microphone_granted() -> bool {
    tauri::async_runtime::spawn_blocking(permissions::microphone_state)
        .await
        .unwrap_or(PermissionState::Unknown)
        == PermissionState::Granted
}

fn live_model_override() -> Option<String> {
    std::env::var("EXEC_LIVE_MODEL")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

async fn check_start_gate<R: Runtime>(
    app: &AppHandle<R>,
    voice_settings: &VoiceSettingsState,
    require_dictation: bool,
) -> Result<crate::voice_settings::VoicePreferences, OnboardingGestureResult> {
    if !signed_in(app) {
        return Err(OnboardingGestureResult::refused("signed_out"));
    }
    if !voice_settings.keys_paused() {
        return Err(OnboardingGestureResult::refused("not_onboarding"));
    }
    let prefs = voice_settings.get();
    if !prefs.enabled || (require_dictation && !prefs.dictation) {
        return Err(OnboardingGestureResult::refused("disabled"));
    }
    if !microphone_granted().await {
        return Err(OnboardingGestureResult::refused("microphone_permission"));
    }
    if !signed_in(app) {
        return Err(OnboardingGestureResult::refused("signed_out"));
    }
    if !voice_settings.keys_paused() {
        return Err(OnboardingGestureResult::refused("not_onboarding"));
    }
    Ok(prefs)
}

fn ensure_onboarding_binding(
    bridge: &super::bridge::VoiceInputBridge,
    voice: Option<String>,
    needs_bind: bool,
) {
    if needs_bind {
        let _ = bridge.bind_conversation(
            Some(ONBOARDING_CONVERSATION_ID.into()),
            live_model_override(),
            voice,
            true,
        );
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn onboarding_dictation_gesture<R: Runtime>(
    webview: Webview<R>,
    voice_settings: State<'_, Arc<VoiceSettingsState>>,
    gesture: OnboardingDictationGesture,
) -> Result<OnboardingGestureResult, String> {
    console_only(&webview)?;
    let app = webview.app_handle();
    if matches!(gesture, OnboardingDictationGesture::Down) {
        if let Err(refused) = check_start_gate(app, &voice_settings, true).await {
            return Ok(refused);
        }
    }
    if dictation::on_onboarding_gesture(app, gesture) {
        Ok(OnboardingGestureResult::ok())
    } else {
        Ok(OnboardingGestureResult::refused("unavailable"))
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn onboarding_voice_gesture<R: Runtime>(
    webview: Webview<R>,
    slot: State<'_, Arc<BridgeSlot>>,
    voice_settings: State<'_, Arc<VoiceSettingsState>>,
    state: State<'_, OnboardingVoiceState>,
    gesture: OnboardingVoiceGesture,
) -> Result<OnboardingGestureResult, String> {
    console_only(&webview)?;
    let app = webview.app_handle();
    match gesture {
        OnboardingVoiceGesture::PttDown | OnboardingVoiceGesture::HandsfreeLock => {
            let epoch = state.epoch();
            let prefs = match check_start_gate(app, &voice_settings, false).await {
                Ok(prefs) => prefs,
                Err(refused) => return Ok(refused),
            };
            let Some(bridge) = slot.get("onboarding voice") else {
                return Ok(OnboardingGestureResult::refused("unavailable"));
            };
            dictation::reset_for_runtime(app);
            let accepted = if gesture == OnboardingVoiceGesture::PttDown {
                let (admitted, needs_bind) = state.begin_hold(epoch);
                if !admitted {
                    return Ok(OnboardingGestureResult::ok());
                }
                ensure_onboarding_binding(&bridge, prefs.voice, needs_bind);
                bridge.onboarding_ptt_start()
            } else {
                let (admitted, from_hold, needs_bind) = state.lock_handsfree(epoch);
                if !admitted {
                    return Ok(OnboardingGestureResult::ok());
                }
                ensure_onboarding_binding(&bridge, prefs.voice, needs_bind);
                if from_hold {
                    bridge.toggle_handsfree()
                } else {
                    bridge.onboarding_lock_handsfree()
                }
            };
            if accepted == WriteAcceptance::Rejected {
                state.clear_call();
                return Ok(OnboardingGestureResult::refused("unavailable"));
            }
            Ok(OnboardingGestureResult::ok())
        }
        OnboardingVoiceGesture::PttUp => {
            if state.release_hold() {
                if let Some(bridge) = slot.get("onboarding voice release") {
                    let _ = bridge.ptt_stop();
                }
            }
            Ok(OnboardingGestureResult::ok())
        }
        OnboardingVoiceGesture::End => {
            state.clear_call();
            if let Some(bridge) = slot.get("onboarding voice end") {
                let _ = bridge.end_session().await;
            }
            Ok(OnboardingGestureResult::ok())
        }
        OnboardingVoiceGesture::Leave => {
            let was_bound = state.reset();
            if was_bound {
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
