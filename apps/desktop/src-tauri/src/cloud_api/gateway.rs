//! Desktop implementation of the portable authenticated cloud capability.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use tauri::{AppHandle, Manager};

use exec_domain::cloud_api::{send_authorized, CloudApiClient, CloudGateway, Request};

use crate::reliability::{ServiceError, SuggestedActionKind};

const MIN_TOKEN_LIFETIME_SECONDS: i64 = 30;

pub(crate) struct DesktopCloudGateway {
    app: AppHandle,
}

impl DesktopCloudGateway {
    pub(crate) fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl CloudGateway for DesktopCloudGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        Box::pin(async move {
            let client = self
                .app
                .try_state::<Arc<CloudApiClient>>()
                .ok_or_else(cloud_unavailable)?
                .inner()
                .clone();
            let auth = self
                .app
                .try_state::<Arc<crate::auth::AuthService>>()
                .ok_or_else(cloud_unavailable)?
                .inner()
                .clone();

            // Obtain the current session for every request. This retains the
            // existing organization-switch and token-refresh semantics.
            let session = crate::auth::ensure_or_request_refresh(
                &self.app,
                &auth,
                MIN_TOKEN_LIFETIME_SECONDS,
            )
            .await
            .map_err(|error| match error.as_str() {
                "signed_out" => ServiceError::new("signed_out", "Sign in to continue.", false),
                "auth_logout_pending" => ServiceError::new(
                    "auth_logout_pending",
                    "Finish signing out to continue.",
                    false,
                ),
                _ => cloud_unavailable(),
            })?
            .ok_or_else(|| {
                ServiceError::new(
                    "session_refreshing",
                    "Reconnecting your account. Try again.",
                    true,
                )
                .with_action(SuggestedActionKind::Retry, "Try again")
            })?;

            send_authorized(&client, &session.token, request).await
        })
    }
}

fn cloud_unavailable() -> ServiceError {
    ServiceError::new(
        "cloud_unavailable",
        "Couldn't load your workspace. Try again.",
        true,
    )
    .with_action(SuggestedActionKind::Retry, "Try again")
}
