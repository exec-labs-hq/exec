//! Refresh in-memory `AuthService` and Voice Input Host credentials when `oss-local.token` rotates.

use std::sync::Arc;

use tauri::{AppHandle, Manager};

use super::{api_sync, OssState, OSS_LOCAL_DISPLAY_NAME, OSS_LOCAL_USER_ID, OSS_TOKEN_EXPIRES_AT};
use crate::auth::{AuthService, ClerkSessionSync, PublicUser};
use crate::BridgeSlot;

/// Re-synchronizes the native session and Voice Input Host when `execd` rotates
/// `<data_root>/oss-local.token` across a daemon restart. Preserves `transition_epoch`
/// because `user.id` stays `OSS_LOCAL_USER_ID`.
pub async fn refresh_session_if_rotated(app: &AppHandle) {
    let Some(oss) = app.try_state::<Arc<OssState>>().map(|s| s.inner().clone()) else {
        return;
    };
    if !oss.is_oss_mode() {
        return;
    }
    let Some(auth) = app
        .try_state::<Arc<AuthService>>()
        .map(|s| s.inner().clone())
    else {
        return;
    };
    if auth.current_user_id().as_deref() != Some(OSS_LOCAL_USER_ID) {
        return;
    }
    let reader = oss.clone();
    let Some(disk_token) = tauri::async_runtime::spawn_blocking(move || reader.local_token())
        .await
        .ok()
        .flatten()
    else {
        return;
    };
    let in_memory_matches = auth
        .ensure(0)
        .await
        .is_ok_and(|session| session.token == disk_token);
    if in_memory_matches {
        api_sync::retry_dictation_sync(app).await;
        return;
    }
    let Some(slot) = app
        .try_state::<Arc<BridgeSlot>>()
        .map(|s| s.inner().clone())
    else {
        return;
    };
    let session = ClerkSessionSync {
        auth_epoch: auth.transition_epoch(),
        token: disk_token,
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
    if crate::auth::sync_session_for_initiator(
        app.clone(),
        "console".to_owned(),
        auth,
        slot,
        session,
    )
    .await
    .is_ok()
    {
        tracing::info!(target: "oss", "reloaded rotated oss local credential into native session");
        let sync_app = app.clone();
        tauri::async_runtime::spawn(async move {
            api_sync::sync_providers(&sync_app, &oss).await;
        });
    }
}
