//! Plays-a-sample support for the voice picker: asks the cloud for a short spoken sample.
//!
//! The provider key never reaches the desktop. The server owns the sample text, so the shell only
//! names a voice from the known list and forwards the bounded audio to Settings.

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use super::VOICES;
use crate::cloud_api::{send_scoped, Request};
use crate::reliability::ServiceError;
use crate::voice_input::console_only;

/// One short sample, ready for the page to decode and play.
#[derive(Debug, Serialize, Deserialize)]
pub struct VoicePreview {
    pub mime: String,
    /// Base64 audio.
    pub audio: String,
}

/// A short spoken sample of one voice.
#[tauri::command(rename_all = "snake_case")]
pub async fn voice_preview<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    app: tauri::AppHandle,
    auth: tauri::State<'_, Arc<crate::auth::AuthService>>,
    voice: String,
) -> Result<VoicePreview, ServiceError> {
    console_only(&webview).map_err(|message| ServiceError::new("forbidden", message, false))?;
    if crate::oss::is_gemini_unconfigured(&app) {
        return Err(ServiceError::new(
            "voice_not_configured",
            "Add your Gemini API key in General settings to preview voices.",
            false,
        ));
    }
    if !VOICES.contains(&voice.as_str()) {
        return Err(ServiceError::new(
            "invalid_request",
            "That voice is not available.",
            false,
        ));
    }
    let request = Request::post(
        &["v1", "voice", "preview"],
        serde_json::json!({ "voice": voice }),
    )?;
    send_scoped(&app, auth.transition_epoch(), request).await
}
