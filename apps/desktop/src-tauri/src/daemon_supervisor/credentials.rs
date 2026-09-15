use std::sync::Arc;

use exec_daemon::client::{CredentialResponder, CredentialResult};
use exec_daemon::wire::WireCredential;
use tauri::AppHandle;

use crate::auth::{self, AuthService};

pub(super) struct NativeCredentials {
    pub(super) app: AppHandle,
    pub(super) auth: Arc<AuthService>,
}

impl CredentialResponder for NativeCredentials {
    fn credential(&self, minimum_validity_ms: i64) -> CredentialResult {
        let seconds = (minimum_validity_ms.max(0) + 999) / 1_000;
        match tauri::async_runtime::block_on(auth::ensure_or_request_refresh(
            &self.app, &self.auth, seconds,
        )) {
            Ok(Some(session)) => CredentialResult::Available(WireCredential {
                bearer: session.token,
                expires_at_ms: session.expires_at.saturating_mul(1_000),
            }),
            Ok(None) | Err(_) => CredentialResult::Unavailable,
        }
    }
}
