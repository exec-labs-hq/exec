//! One drain retains its admitted account from selection through HTTP and settlement.
use super::{Batch, Cloud, Outbox};
use crate::auth::AuthService;
use crate::cloud_api::{send_scoped_gated, Request};
use crate::daemon_supervisor::DaemonSupervisor;
use std::sync::Arc;
use tauri::{AppHandle, Manager};

struct DaemonOutbox {
    supervisor: Arc<DaemonSupervisor>,
    user_id: String,
}
impl DaemonOutbox {
    async fn call(
        &self,
        operation: &str,
        mut payload: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        // The daemon compares this with its own verified actor; it grants no authority.
        payload["expected_user_id"] = self.user_id.clone().into();
        let supervisor = self.supervisor.clone();
        let operation = operation.to_owned();
        tauri::async_runtime::spawn_blocking(move || supervisor.call(operation, payload))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.code)
    }
}
impl Outbox for DaemonOutbox {
    async fn next(&self, limit: i64) -> Result<Option<Batch>, String> {
        let value = self
            .call("usage_outbox_next", serde_json::json!({"limit": limit}))
            .await?;
        if value.is_null() {
            return Ok(None);
        }
        Ok(Some(Batch {
            organization_id: value["organization_id"].as_str().map(str::to_string),
            events: value["events"].as_array().cloned().unwrap_or_default(),
        }))
    }
    async fn synced(&self, request_ids: Vec<String>) -> Result<(), String> {
        self.call(
            "usage_outbox_settle",
            serde_json::json!({"outcome":"synced","request_ids":request_ids}),
        )
        .await
        .map(drop)
    }
    async fn unsendable(&self, request_ids: Vec<String>, reason: &str) -> Result<(), String> {
        self.call(
            "usage_outbox_settle",
            serde_json::json!({"outcome":"unsendable","request_ids":request_ids,"reason":reason}),
        )
        .await
        .map(drop)
    }
}
struct AppCloud<'a> {
    app: &'a AppHandle,
    epoch: u64,
    user_id: String,
}
impl Cloud for AppCloud<'_> {
    async fn post(
        &self,
        organization_id: Option<&str>,
        body: serde_json::Value,
    ) -> Result<(), String> {
        let segments = match organization_id {
            Some(org) => vec!["v1", "organizations", org, "usage", "events"],
            None => vec!["v1", "usage", "events"],
        };
        let request = Request::post(&segments, body).map_err(|error| error.code)?;
        let auth = self
            .app
            .try_state::<Arc<AuthService>>()
            .ok_or("auth_unavailable")?
            .inner()
            .clone();
        let expected_user = self.user_id.clone();
        send_scoped_gated::<serde_json::Value, _, _, _>(
            self.app,
            self.epoch,
            || async { Ok(()) },
            move || {
                // The actor check also covers native session publication's commit boundary.
                if auth
                    .verified_principal_parts()
                    .is_some_and(|(user, _, _)| user == expected_user)
                {
                    Ok(())
                } else {
                    Err(crate::reliability::ServiceError::new(
                        "account_changed",
                        "Your account changed. Try again.",
                        true,
                    ))
                }
            },
            request,
        )
        .await
        .map(drop)
        .map_err(|error| error.code)
    }
}
pub(super) async fn drain(app: &AppHandle) -> Result<(), String> {
    let auth = app
        .try_state::<Arc<AuthService>>()
        .ok_or("auth_unavailable")?;
    let epoch = auth.transition_epoch();
    let (user_id, _, _) = auth.verified_principal_parts().ok_or("signed_out")?;
    if auth.transition_epoch() != epoch {
        return Err("account_changed".into());
    }
    let supervisor = app
        .try_state::<Arc<DaemonSupervisor>>()
        .ok_or("core service unavailable")?
        .inner()
        .clone();
    super::drain_with(
        &DaemonOutbox {
            supervisor,
            user_id: user_id.clone(),
        },
        &AppCloud {
            app,
            epoch,
            user_id,
        },
    )
    .await
}
