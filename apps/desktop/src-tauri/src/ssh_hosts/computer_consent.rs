//! Runner-authoritative Computer use consent and durable revocation intent.

use std::sync::Arc;

use exec_daemon::client::DaemonClient;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::router::SshHostRouter;
use super::router_session::ConnectionStamp;
use super::types::{SshHostState, SshHostUpdateInput};

const CONSENT_DEADLINE_MS: i64 = 5_000;

#[derive(Debug, PartialEq, Eq)]
pub(super) struct ComputerConsent {
    enabled: bool,
    ready: Option<bool>,
}

impl ComputerConsent {
    fn decode(value: &Value) -> Result<Self, ServiceError> {
        Ok(Self {
            enabled: value
                .get("optInEnabled")
                .and_then(Value::as_bool)
                .ok_or_else(unconfirmed_consent)?,
            ready: value.get("ready").and_then(Value::as_bool),
        })
    }
}

fn unconfirmed_consent() -> ServiceError {
    ServiceError::new(
        "computer_consent_unconfirmed",
        "The SSH host did not confirm Computer use settings.",
        true,
    )
}

fn read_consent(client: &DaemonClient) -> Result<ComputerConsent, ServiceError> {
    let response = client
        .call(
            "remote_tool_state",
            json!({ "kind": "computer" }),
            &uuid::Uuid::new_v4().to_string(),
            CONSENT_DEADLINE_MS,
        )
        .map_err(|_| unconfirmed_consent())?;
    ComputerConsent::decode(&response["computer"])
}

fn change_consent(client: &DaemonClient, enabled: bool) -> Result<ComputerConsent, ServiceError> {
    change_consent_with(enabled, |payload| {
        client
            .call(
                "remote_tool_action",
                payload,
                &uuid::Uuid::new_v4().to_string(),
                CONSENT_DEADLINE_MS,
            )
            .map_err(|_| unconfirmed_consent())
    })
}

fn change_consent_with(
    enabled: bool,
    mut call: impl FnMut(Value) -> Result<Value, ServiceError>,
) -> Result<ComputerConsent, ServiceError> {
    let opt_in =
        call(json!({ "action": "computer_set_opt_in", "enabled": enabled, "consent": enabled }))?;
    let consent = ComputerConsent::decode(&opt_in)?;
    if consent.enabled != enabled {
        return Err(unconfirmed_consent());
    }
    if enabled {
        return Ok(consent);
    }
    let stopped = call(json!({ "action": "computer_stop" }))?;
    let consent = ComputerConsent::decode(&stopped)?;
    if consent.enabled || stopped.get("active").and_then(Value::as_bool) != Some(false) {
        return Err(unconfirmed_consent());
    }
    Ok(consent)
}

impl SshHostRouter {
    pub(super) fn update_host_settings(
        self: &Arc<Self>,
        user_id: &str,
        auth_epoch: u64,
        input: &SshHostUpdateInput,
    ) -> Result<(), ServiceError> {
        let now_ms = chrono::Utc::now().timestamp_millis();
        let save = || {
            self.catalog
                .apply_update(user_id, input, now_ms)
                .map(|_| ())
        };
        let Some(enabled) = input.computer_use_opt_in else {
            self.commit_for_account(user_id, auth_epoch, save)?;
            self.emit_hosts_changed(Some(&input.host_id));
            return Ok(());
        };

        // Serialize runner consent changes with connection admission. Never hold
        // the account or connection slot lock while waiting for a runner.
        let _turn = self
            .catalog
            .computer_consent
            .lock()
            .map_err(|_| ServiceError::internal())?;
        let (host, connected) = self.commit_for_account(user_id, auth_epoch, || {
            let host = self.catalog.get_for_use(user_id, &input.host_id)?;
            let connected = match self.live_slot_for(user_id, &input.host_id, auth_epoch) {
                Some((SshHostState::Connected, Some(client), stamp)) => Some((client, stamp)),
                _ => None,
            };
            Ok((host, connected))
        })?;
        if enabled && (connected.is_none() || host.pending_consent_revoke) {
            return Err(ServiceError::new(
                "computer_consent_requires_connection",
                "Reconnect to confirm Computer use settings before allowing access.",
                true,
            ));
        }

        // Also stage a revoke before an enable. A dropped response cannot leave
        // an unconfirmed opt-in trusted by a later connection.
        if enabled {
            let (_, stamp) = connected.as_ref().ok_or_else(unconfirmed_consent)?;
            self.with_connected(stamp, save)?;
        } else {
            self.commit_for_account(user_id, auth_epoch, save)?;
        }
        let Some((client, stamp)) = connected else {
            self.emit_hosts_changed(Some(&input.host_id));
            return Ok(());
        };
        let result = match change_consent(&client, enabled) {
            Ok(acknowledged) => {
                self.with_connected(&stamp, || self.record_consent(&stamp, acknowledged))
            }
            Err(error) => {
                tracing::warn!(code = %error.code, "Runner Computer use consent was not confirmed");
                if enabled {
                    Err(error)
                } else {
                    // The revocation remains durable and is retried at admission.
                    Ok(())
                }
            }
        };
        if enabled && result.is_err() {
            if let Ok(disabled) = change_consent(&client, false) {
                let _ = self.with_connected(&stamp, || self.record_consent(&stamp, disabled));
            }
        }
        self.emit_hosts_changed(Some(&input.host_id));
        result
    }

    pub(super) fn consent_before_install(
        &self,
        stamp: &ConnectionStamp,
        client: &DaemonClient,
    ) -> Result<Option<ComputerConsent>, ServiceError> {
        let host = self.with_attempt(stamp, |_| {
            self.catalog.get_for_use(&stamp.user_id, &stamp.host_id)
        })?;
        if host.pending_consent_revoke {
            change_consent(client, false).map(Some)
        } else {
            Ok(read_consent(client).ok())
        }
    }

    pub(super) fn record_consent(
        &self,
        stamp: &ConnectionStamp,
        acknowledged: ComputerConsent,
    ) -> Result<(), ServiceError> {
        self.catalog
            .mutate_for_user(&stamp.user_id, &stamp.host_id, None, |host| {
                host.capabilities.computer_use_opt_in = acknowledged.enabled;
                host.capabilities.computer_use_consent_confirmed = true;
                if let Some(ready) = acknowledged.ready {
                    host.capabilities.computer_use_ready = ready;
                }
                host.pending_consent_revoke = false;
                Ok(())
            })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revoke_requires_both_disabled_consent_and_completed_teardown() {
        let mut calls = Vec::new();
        let not_stopped = change_consent_with(false, |payload| {
            calls.push(payload);
            Ok(json!({ "optInEnabled": false, "active": true }))
        });
        assert!(not_stopped.is_err());
        assert_eq!(
            calls[0],
            json!({ "action": "computer_set_opt_in", "enabled": false, "consent": false })
        );
        assert_eq!(calls[1], json!({ "action": "computer_stop" }));

        let stopped = change_consent_with(false, |_| {
            Ok(json!({
                "optInEnabled": false, "active": false, "ready": true,
            }))
        })
        .unwrap();
        assert_eq!(
            stopped,
            ComputerConsent {
                enabled: false,
                ready: Some(true)
            }
        );
    }
}
