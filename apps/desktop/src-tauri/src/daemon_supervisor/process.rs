use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use exec_daemon::client::{connect_with, ConnectionOptions, DaemonClientError};
use exec_daemon::transport::token::ChannelToken;
use exec_protocol::TerminalErrorCode;
use tauri::{Emitter, Manager};

use super::{
    effects, engine_unavailable, incompatible_engine, DaemonSupervisor, NativeCredentials,
    ServiceHealth, CONNECT_RETRY, CONNECT_TIMEOUT, UPGRADE_CONNECT_TIMEOUT,
};

const INCOMPATIBLE_PEER_GRACE: Duration = Duration::from_secs(3);

fn connect_budget(requires_upgrade: bool) -> Duration {
    if requires_upgrade {
        UPGRADE_CONNECT_TIMEOUT
    } else {
        CONNECT_TIMEOUT
    }
}

enum ConnectionFailure {
    Unavailable,
    Incompatible,
}

enum IncompatiblePeerResolution {
    Connected,
    ReadyToSpawn,
}

impl DaemonSupervisor {
    pub(super) fn reconnect_in_background(self: &Arc<Self>) {
        if self.require_open().is_err()
            || self
                .reconnecting
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
        {
            return;
        }
        crate::metrics::child_restarted(crate::metrics::Child::Engine);
        self.publish_health(ServiceHealth::reconnecting());
        let supervisor = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = supervisor.start() {
                supervisor.reconnecting.store(false, Ordering::Release);
                if supervisor.require_open().is_ok() {
                    supervisor.publish_failure_health(&error);
                }
            }
        });
    }

    pub(super) fn connect_or_spawn(
        self: &Arc<Self>,
    ) -> Result<(), exec_domain::reliability::ServiceError> {
        if super::service::managed_background() {
            super::service::ensure(self)?;
        } else {
            super::foreign_peer::evict_foreign_engine(&self.data_root.join("execd.sock"))?;
        }
        match self.connect_live() {
            Ok(()) => return Ok(()),
            Err(ConnectionFailure::Incompatible) => match self.resolve_incompatible_peer()? {
                IncompatiblePeerResolution::Connected => return Ok(()),
                IncompatiblePeerResolution::ReadyToSpawn => {}
            },
            Err(ConnectionFailure::Unavailable) => {}
        }
        let upgrading =
            exec_domain::store::Store::requires_upgrade(&self.data_root.join("exec.db"))
                .unwrap_or(false);
        self.start_process()?;
        let bundled_oss = super::service::managed_background() && crate::oss::is_oss_mode();
        let deadline = Instant::now() + connect_budget(upgrading || bundled_oss);
        while Instant::now() < deadline {
            self.require_open()?;
            match self.connect_live() {
                Ok(()) => return Ok(()),
                Err(ConnectionFailure::Incompatible) => {
                    self.clear_client();
                    return Err(incompatible_engine());
                }
                Err(ConnectionFailure::Unavailable) => {}
            }
            if self.owned_child_exited() {
                break;
            }
            thread::sleep(CONNECT_RETRY);
        }
        self.clear_client();
        Err(engine_unavailable())
    }

    fn resolve_incompatible_peer(
        self: &Arc<Self>,
    ) -> Result<IncompatiblePeerResolution, exec_domain::reliability::ServiceError> {
        if super::service::managed_background() {
            super::service::restart(self)?;
            return Ok(IncompatiblePeerResolution::ReadyToSpawn);
        }
        if self.owned_child_running() {
            self.stop_owned_child_and_wait()?;
            return Ok(IncompatiblePeerResolution::ReadyToSpawn);
        }

        let deadline = Instant::now() + INCOMPATIBLE_PEER_GRACE;
        while Instant::now() < deadline {
            self.require_open()?;
            match self.connect_live() {
                Ok(()) => return Ok(IncompatiblePeerResolution::Connected),
                Err(ConnectionFailure::Unavailable) => {
                    return Ok(IncompatiblePeerResolution::ReadyToSpawn)
                }
                Err(ConnectionFailure::Incompatible) => thread::sleep(CONNECT_RETRY),
            }
        }
        Err(incompatible_engine())
    }

    fn connect_live(self: &Arc<Self>) -> Result<(), ConnectionFailure> {
        self.require_open()
            .map_err(|_| ConnectionFailure::Unavailable)?;
        // Release the previous provider before this connection publishes its
        // catalog. A reconnect must never replace a provider that still owns
        // browser pages from its terminal sessions.
        self.clear_client();
        let token =
            ChannelToken::read(&self.data_root).map_err(|_| ConnectionFailure::Unavailable)?;
        let (principal, session_epoch) = {
            let session = self
                .session
                .lock()
                .map_err(|_| ConnectionFailure::Unavailable)?;
            (session.principal.clone(), session.epoch)
        };
        let client = connect_with(
            &self.data_root.join("execd.sock"),
            &token,
            ConnectionOptions {
                principal,
                session_epoch,
                credential_responder: Some(Arc::new(NativeCredentials {
                    app: self.app.clone(),
                    auth: self.auth.clone(),
                })),
                shell_effect_responder: Some(Arc::new(effects::DesktopEffects::new(
                    self.app.clone(),
                ))),
                tool_provider: Some(Arc::new(crate::agent_tools::AgentTools::new(
                    self.app.clone(),
                ))),
            },
        )
        .map_err(classify_connection_error)?;
        client
            .subscribe("desktop-core")
            .map_err(classify_connection_error)?;
        let client = Arc::new(client);
        self.start_event_pump(&client);
        // Publication may have changed while connecting. Replay and installation
        // share its lock so a late connection cannot restore a prior account.
        {
            let session = self
                .session
                .lock()
                .map_err(|_| ConnectionFailure::Unavailable)?;
            client
                .update_session(session.epoch, session.principal.clone())
                .map_err(classify_connection_error)?;
            if let Some(oss) = self.app.try_state::<Arc<crate::oss::OssState>>() {
                if oss.is_oss_mode() {
                    client
                        .update_oss_memory(oss.resolved_keys().openrouter.is_some())
                        .map_err(classify_connection_error)?;
                    let refresh_app = self.app.clone();
                    tauri::async_runtime::spawn(async move {
                        crate::oss::refresh_session_if_rotated(&refresh_app).await;
                    });
                }
            }
            let mut installed = self
                .client
                .lock()
                .map_err(|_| ConnectionFailure::Unavailable)?;
            self.require_open()
                .map_err(|_| ConnectionFailure::Unavailable)?;
            *installed = Some(client);
        }
        Ok(())
    }

    fn start_event_pump(&self, client: &Arc<exec_daemon::client::DaemonClient>) {
        let Some(events) = client.take_events() else {
            return;
        };
        let app = self.app.clone();
        thread::spawn(move || {
            // The daemon already scopes delivery: an owner-scoped event only
            // reaches this one authorized connection, and every payload carries
            // the id (terminal, thread, session) the renderer keys on. A plain
            // app-level emit is therefore correct - each window ignores events
            // that are not its own - and matches the pre-daemon behavior.
            while let Ok(event) = events.recv() {
                // Native-only: consumed here, never forwarded to a webview. Strict six-key decode; a
                // malformed payload or an unknown state is dropped.
                if event.name == crate::studio::canvas_cleanup::CANVAS_CLEANUP_EVENT {
                    if let (Some(cleanup), Some(state)) = (
                        crate::studio::canvas_cleanup::CanvasHarnessCleanup::decode(event.payload),
                        app.try_state::<Arc<crate::studio::state::StudioState>>(),
                    ) {
                        state.inner().apply_canvas_cleanup(cleanup);
                    }
                    continue;
                }
                let _ = app.emit(&event.name, event.payload);
            }
        });
    }
}

fn classify_connection_error(error: DaemonClientError) -> ConnectionFailure {
    match error {
        DaemonClientError::Operation(error)
            if error.code == TerminalErrorCode::UnsupportedVersion =>
        {
            ConnectionFailure::Incompatible
        }
        _ => ConnectionFailure::Unavailable,
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use exec_daemon::client::DaemonClientError;
    use exec_protocol::{TerminalError, TerminalErrorCode};

    use super::{
        classify_connection_error, connect_budget, ConnectionFailure, CONNECT_TIMEOUT,
        UPGRADE_CONNECT_TIMEOUT,
    };

    #[test]
    fn a_protocol_mismatch_has_a_distinct_recovery_path() {
        let error = DaemonClientError::Operation(TerminalError {
            code: TerminalErrorCode::UnsupportedVersion,
            detail: HashMap::new(),
            retryable: false,
        });
        assert!(matches!(
            classify_connection_error(error),
            ConnectionFailure::Incompatible
        ));
    }

    #[test]
    fn an_unreachable_engine_is_not_reported_as_a_protocol_mismatch() {
        assert!(matches!(
            classify_connection_error(DaemonClientError::Transport("closed".into())),
            ConnectionFailure::Unavailable
        ));
    }

    #[test]
    fn store_upgrades_receive_extended_daemon_connect_budget() {
        assert_eq!(connect_budget(false), CONNECT_TIMEOUT);
        assert_eq!(connect_budget(true), UPGRADE_CONNECT_TIMEOUT);
        assert!(connect_budget(true) > connect_budget(false));
    }
}
