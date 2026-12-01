//! Tauri IPC commands for OSS provider management and local session publication.

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use super::store::{self, OssProvidersPatch};
use super::telemetry::{record_refusal, Surface};
use super::{
    api_sync, is_oss_mode, OssProvidersStatus, OssState, EV_OSS_PROVIDERS_CHANGED,
    OSS_LOCAL_DISPLAY_NAME, OSS_LOCAL_USER_ID, OSS_TOKEN_EXPIRES_AT,
};
use crate::auth::{AuthService, ClerkSessionReceipt, ClerkSessionSync, PublicUser};
use crate::ipc::{self, ErrorEvent};
use crate::reliability::ServiceError;
use crate::ui_webview::{is_console, CallerWebview};
use crate::BridgeSlot;

fn forbidden() -> ServiceError {
    ServiceError::new("forbidden", "This action is unavailable here.", false)
}

/// Provider status, keys and the local session belong to the Console alone. The auth window, the
/// companion window and native child pages (browser tabs, artifacts) are refused before any state is read.
pub(crate) fn authorize_console<R: Runtime>(
    webview: &CallerWebview<R>,
) -> Result<(), ServiceError> {
    if is_console(webview) {
        Ok(())
    } else {
        Err(forbidden())
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn oss_providers_get<R: Runtime>(
    webview: CallerWebview<R>,
    state: State<'_, Arc<OssState>>,
) -> Result<OssProvidersStatus, ServiceError> {
    authorize_console(&webview)?;
    Ok(state.status())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn oss_providers_save(
    app: AppHandle,
    webview: CallerWebview,
    state: State<'_, Arc<OssState>>,
    slot: State<'_, Arc<BridgeSlot>>,
    patch: OssProvidersPatch,
) -> Result<OssProvidersStatus, ServiceError> {
    authorize_console(&webview)?;
    if !state.is_oss_mode() {
        return Err(forbidden());
    }
    let oss = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || oss.apply_patch(patch))
        .await
        .map_err(|_| ServiceError::internal())??;

    if !outcome.status.gemini.configured {
        crate::voice_input::dictation::reset(&app);
        crate::screen::ink::cancel(&app);
        if let Some(bridge) = slot.ready_voice() {
            bridge.set_wake_listening(false);
            let _ = bridge.end_session().await;
        }
    } else if outcome.gemini_became_configured {
        crate::voice_input::wake::sync_on_host_ready(&app).await;
    }

    // Pushes whatever is newest at this moment, so overlapping saves converge on the last one.
    api_sync::sync_providers(&app, state.inner()).await;
    crate::ipc::emit_all(&app, EV_OSS_PROVIDERS_CHANGED, outcome.status.clone());
    Ok(outcome.status)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_oss_session(
    app: AppHandle,
    webview: CallerWebview,
    service: State<'_, Arc<AuthService>>,
    bridge_slot: State<'_, Arc<BridgeSlot>>,
    oss: State<'_, Arc<OssState>>,
) -> Result<ClerkSessionReceipt, ServiceError> {
    authorize_console(&webview)?;
    if !oss.is_oss_mode() {
        return Err(forbidden());
    }
    let auth_service = service.inner().clone();
    let slot = bridge_slot.inner().clone();
    let initiator = webview.label().to_owned();
    // The session bearer is the per-user local credential the API verifies on every request.
    let reader = oss.inner().clone();
    let token = tauri::async_runtime::spawn_blocking(move || reader.local_token())
        .await
        .ok()
        .flatten()
        .ok_or_else(|| {
            ServiceError::new(
                "oss_token_unavailable",
                "Exec could not prepare its local credential. Check that the app data folder is writable and restart Exec.",
                false,
            )
        })?;
    // Fire and forget: the push retries for a few seconds when the API is still starting, and the
    // session must not wait on it.
    let sync_app = app.clone();
    let sync_state = oss.inner().clone();
    tauri::async_runtime::spawn(async move {
        api_sync::sync_providers(&sync_app, &sync_state).await;
    });
    let session = ClerkSessionSync {
        auth_epoch: auth_service.transition_epoch(),
        token,
        expires_at: OSS_TOKEN_EXPIRES_AT,
        user: PublicUser {
            id: OSS_LOCAL_USER_ID.to_owned(),
            email: String::new(),
            email_verified: true,
            display_name: OSS_LOCAL_DISPLAY_NAME.to_owned(),
            given_name: String::new(),
            family_name: String::new(),
            avatar_url: String::new(),
        },
    };
    let receipt = crate::auth::sync_session_for_initiator(
        app.clone(),
        initiator,
        auth_service,
        slot,
        session,
    )
    .await?;

    if app
        .get_window("console")
        .is_some_and(|win| !win.is_visible().unwrap_or(false))
    {
        crate::show_exec_console_window(&app, None, true);
    }

    Ok(receipt)
}

/// True ONLY when OSS mode is active and no Gemini API key is configured.
pub(crate) fn is_gemini_unconfigured<R: Runtime>(app: &AppHandle<R>) -> bool {
    if let Some(oss) = app.try_state::<Arc<OssState>>() {
        return oss.is_oss_mode() && !oss.is_gemini_configured();
    }
    is_oss_mode() && store::resolve_gemini_env(|name| std::env::var(name).ok()).is_none()
}

/// True ONLY when OSS mode is active and no OpenRouter API key is configured.
pub(crate) fn is_openrouter_unconfigured<R: Runtime>(app: &AppHandle<R>) -> bool {
    if let Some(oss) = app.try_state::<Arc<OssState>>() {
        return oss.is_oss_mode() && !oss.status().openrouter.configured;
    }
    is_oss_mode() && store::resolve_openrouter_env(|name| std::env::var(name).ok()).is_none()
}

pub(crate) fn generation_not_configured_for_kind(kind: &str) -> ServiceError {
    record_refusal(Surface::Generation);
    let message = match kind {
        "image" => {
            "Image generation requires an OpenRouter API key. Add OPENROUTER_API_KEY in Settings > General."
        }
        "voice" => {
            "Voice generation requires an OpenRouter API key. Add OPENROUTER_API_KEY in Settings > General."
        }
        "music" => {
            "Music generation requires an OpenRouter API key. Add OPENROUTER_API_KEY in Settings > General."
        }
        "sfx" => {
            "Sound effect generation requires an OpenRouter API key. Add OPENROUTER_API_KEY in Settings > General."
        }
        "transcribe" => {
            "Caption transcription requires an OpenRouter API key. Add OPENROUTER_API_KEY in Settings > General."
        }
        _ => {
            "Media generation requires an OpenRouter API key. Add OPENROUTER_API_KEY in Settings > General."
        }
    };
    ServiceError::new("generation_not_configured", message, false)
}

/// Tells the person voice needs a Gemini key, and first removes the unconfigured dictation notice so the
/// two never stack in the same corner or sidebar slot (the other order is handled by the Console).
pub(crate) fn notify_voice_not_configured(app: &AppHandle) {
    crate::voice_input::dictation::dismiss_not_configured(app);
    emit_voice_not_configured(app);
}

pub(crate) fn emit_voice_not_configured<R: Runtime>(app: &AppHandle<R>) {
    record_refusal(Surface::Voice);
    let _ = app.emit(
        ipc::EV_ERROR,
        ErrorEvent {
            kind: "voice_not_configured".into(),
            message: "Voice has not been configured yet. Add your Gemini API key in Settings."
                .into(),
            fix_deeplink: Some("settings".into()),
            transient: true,
        },
    );
}
