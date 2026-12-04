//! Bounded image input and start-gate verification for Console onboarding practice.

use std::fmt::{self, Debug};
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::de::{self, Deserializer, Visitor};
use tauri::{AppHandle, Manager, Runtime};

use super::{OnboardingGestureResult, WriteAcceptance};
use crate::oss::{self, telemetry, DictationReadiness};
use crate::permissions::{self, PermissionState};
use crate::voice_input::bridge::VoiceInputBridge;
use crate::voice_settings::{VoicePreferences, VoiceSettingsState};

pub(crate) const MAX_PRACTICE_IMAGE_CHARS: usize = 64_000;

/// Bounded base64 practice image (`<= 64_000` UTF-8 bytes) accepted from the Console onboarding step.
///
/// Tauri's upstream `ipc::Invoke` parses the outer JSON request envelope in framework code before
/// invoking command argument deserializers. `BoundedPracticeImage` enforces the `64_000`-byte cap
/// at the earliest command-owned boundary without copying oversized strings or running base64
/// decode on them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoundedPracticeImage(String);

impl BoundedPracticeImage {
    pub(super) fn into_inner(self) -> String {
        self.0
    }
}

impl<'de> serde::Deserialize<'de> for BoundedPracticeImage {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct BoundedVisitor;

        impl<'de> Visitor<'de> for BoundedVisitor {
            type Value = BoundedPracticeImage;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(
                    f,
                    "a base64 string of at most {MAX_PRACTICE_IMAGE_CHARS} bytes"
                )
            }

            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                if v.len() > MAX_PRACTICE_IMAGE_CHARS {
                    tracing::warn!(
                        target: "onboarding",
                        bytes = v.len(),
                        reason = "invalid_image",
                        "onboarding gesture refused"
                    );
                    return Err(E::custom("practice image exceeds maximum byte length"));
                }
                Ok(BoundedPracticeImage(v.to_owned()))
            }

            fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
                if v.len() > MAX_PRACTICE_IMAGE_CHARS {
                    tracing::warn!(
                        target: "onboarding",
                        bytes = v.len(),
                        reason = "invalid_image",
                        "onboarding gesture refused"
                    );
                    return Err(E::custom("practice image exceeds maximum byte length"));
                }
                Ok(BoundedPracticeImage(v))
            }
        }

        deserializer.deserialize_string(BoundedVisitor)
    }
}

pub(super) fn refuse<G: Debug>(
    gesture: G,
    wire_reason: &'static str,
    log_reason: &'static str,
) -> OnboardingGestureResult {
    tracing::warn!(
        target: "onboarding",
        gesture = ?gesture,
        reason = %log_reason,
        "onboarding gesture refused"
    );
    OnboardingGestureResult::refused(wire_reason)
}

pub(super) fn signed_in<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Arc<crate::auth::AuthService>>()
        .is_some_and(|auth| auth.current_user_id().is_some())
}

async fn microphone_granted() -> bool {
    tauri::async_runtime::spawn_blocking(permissions::microphone_state)
        .await
        .unwrap_or(PermissionState::Unknown)
        == PermissionState::Granted
}

pub(super) fn live_model_override() -> Option<String> {
    std::env::var("EXEC_LIVE_MODEL")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub(super) async fn check_start_gate<R: Runtime, G: Debug + Copy>(
    app: &AppHandle<R>,
    voice_settings: &VoiceSettingsState,
    require_dictation: bool,
    gesture: G,
) -> Result<VoicePreferences, OnboardingGestureResult> {
    if !signed_in(app) {
        return Err(refuse(gesture, "signed_out", "signed_out"));
    }
    if !voice_settings.keys_paused() {
        return Err(refuse(gesture, "not_onboarding", "not_onboarding"));
    }
    let prefs = voice_settings.get();
    if !prefs.enabled || (require_dictation && !prefs.dictation) {
        return Err(refuse(gesture, "disabled", "disabled"));
    }
    check_provider(app, require_dictation, gesture)?;
    if !microphone_granted().await {
        return Err(refuse(
            gesture,
            "microphone_permission",
            "microphone_permission",
        ));
    }
    if !signed_in(app) {
        return Err(refuse(gesture, "signed_out", "signed_out"));
    }
    if !voice_settings.keys_paused() {
        return Err(refuse(gesture, "not_onboarding", "not_onboarding"));
    }
    check_provider(app, require_dictation, gesture)?;
    Ok(prefs)
}

fn check_provider<R: Runtime, G: Debug + Copy>(
    app: &AppHandle<R>,
    require_dictation: bool,
    gesture: G,
) -> Result<(), OnboardingGestureResult> {
    if require_dictation {
        match oss::dictation_readiness(app) {
            DictationReadiness::Ready(_) => {}
            DictationReadiness::Unconfigured => {
                telemetry::record_refusal(telemetry::Surface::Dictation);
                return Err(refuse(gesture, "unavailable", "not_configured"));
            }
            DictationReadiness::Syncing => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    oss::api_sync::retry_dictation_sync(&app).await;
                });
                return Err(refuse(gesture, "unavailable", "provider_sync_pending"));
            }
        }
    } else if oss::is_gemini_unconfigured(app) {
        telemetry::record_refusal(telemetry::Surface::Voice);
        return Err(refuse(gesture, "unavailable", "not_configured"));
    }
    Ok(())
}

fn is_practice_jpeg(image: &str) -> bool {
    image.len() <= MAX_PRACTICE_IMAGE_CHARS
        && STANDARD.decode(image).is_ok_and(|bytes| {
            bytes.starts_with(&[0xff, 0xd8, 0xff]) && bytes.ends_with(&[0xff, 0xd9])
        })
}

pub(super) fn send_practice_image<R: Runtime>(
    app: &AppHandle<R>,
    settings: &VoiceSettingsState,
    bridge: &VoiceInputBridge,
    image: Option<BoundedPracticeImage>,
) -> Result<(), &'static str> {
    if !signed_in(app) {
        return Err("signed_out");
    }
    if !settings.keys_paused() {
        return Err("not_onboarding");
    }
    let Some(image) = image.map(BoundedPracticeImage::into_inner) else {
        return Err("invalid_image");
    };
    if !is_practice_jpeg(&image) {
        return Err("invalid_image");
    }
    if bridge.onboarding_screen_image(image) == WriteAcceptance::Rejected {
        return Err("unavailable");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::BoundedPracticeImage;

    #[test]
    fn practice_context_requires_a_bounded_base64_jpeg() {
        assert!(super::is_practice_jpeg("/9j/2Q=="));
        assert!(!super::is_practice_jpeg("/9j/"));
        assert!(!super::is_practice_jpeg("not a jpeg"));
        assert!(!super::is_practice_jpeg(&"A".repeat(64_004)));
        assert!(serde_json::from_str::<BoundedPracticeImage>(r#""/9j/2Q==""#).is_ok());
        let oversized = format!(r#""{}""#, "A".repeat(64_001));
        assert!(serde_json::from_str::<BoundedPracticeImage>(&oversized).is_err());
    }
}
