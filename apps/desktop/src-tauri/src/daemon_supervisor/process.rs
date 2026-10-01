use std::process::{Command, Stdio};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use exec_daemon::client::{connect_with, ConnectionOptions, DaemonClientError};
use exec_daemon::transport::token::ChannelToken;
use exec_protocol::TerminalErrorCode;
use tauri::Emitter;

use super::{
    current_principal, daemon_binary, effects, engine_unavailable, exec_mcp_path,
    incompatible_engine, DaemonSupervisor, NativeCredentials, CONNECT_RETRY, CONNECT_TIMEOUT,
};

const INCOMPATIBLE_PEER_GRACE: Duration = Duration::from_secs(3);
const OWNED_CHILD_STOP_GRACE: Duration = Duration::from_secs(5);
const OWNED_CHILD_KILL_GRACE: Duration = Duration::from_secs(1);
const CHILD_EXIT_POLL: Duration = Duration::from_millis(50);

enum ConnectionFailure {
    Unavailable,
    Incompatible,
}

enum IncompatiblePeerResolution {
    Connected,
    ReadyToSpawn,
}

impl DaemonSupervisor {
    pub(super) fn connect_or_spawn(
        self: &Arc<Self>,
    ) -> Result<(), exec_domain::reliability::ServiceError> {
        match self.connect_live() {
            Ok(()) => return Ok(()),
            Err(ConnectionFailure::Incompatible) => match self.resolve_incompatible_peer()? {
                IncompatiblePeerResolution::Connected => return Ok(()),
                IncompatiblePeerResolution::ReadyToSpawn => {}
            },
            Err(ConnectionFailure::Unavailable) => {}
        }
        self.spawn_owned()?;
        let deadline = Instant::now() + CONNECT_TIMEOUT;
        while Instant::now() < deadline {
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
        if self.owned_child_running() {
            self.stop_owned_child_and_wait()?;
            return Ok(IncompatiblePeerResolution::ReadyToSpawn);
        }

        let deadline = Instant::now() + INCOMPATIBLE_PEER_GRACE;
        while Instant::now() < deadline {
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
        // Release the previous provider before this connection publishes its
        // catalog. A reconnect must never replace a provider that still owns
        // browser pages from its terminal sessions.
        self.clear_client();
        let token =
            ChannelToken::read(&self.data_root).map_err(|_| ConnectionFailure::Unavailable)?;
        let client = connect_with(
            &self.data_root.join("execd.sock"),
            &token,
            ConnectionOptions {
                principal: current_principal(&self.auth),
                session_epoch: self
                    .session_epoch
                    .load(std::sync::atomic::Ordering::Acquire),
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
        *self
            .client
            .lock()
            .map_err(|_| ConnectionFailure::Unavailable)? = Some(client);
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
                let _ = app.emit(&event.name, event.payload);
            }
        });
    }

    fn spawn_owned(&self) -> Result<(), exec_domain::reliability::ServiceError> {
        if self.owned_child_running() {
            return Ok(());
        }
        let binary = daemon_binary()?;
        let exec_mcp = exec_mcp_path(&binary);
        let mcp_socket = self.data_root.join(exec_daemon::mcp::SOCKET_NAME);
        let mut command = Command::new(binary);
        command
            .arg("--data-root")
            .arg(&self.data_root)
            .arg("--home-root")
            .arg(&self.home_root)
            // The engine must not outlive this app: if the desktop crashes or is
            // force-killed, an orphaned daemon would keep the data-root lock and
            // block the next launch. It watches this process and drains when gone.
            .arg("--exit-with-parent")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if crate::qa::enabled() {
            command.arg("--isolated-qa");
        }
        // execd hands both to every agent it launches (`exec_domain::mcp_registration`).
        if let Some(exec_mcp) = exec_mcp {
            command.env(exec_domain::mcp_registration::COMMAND_ENV, exec_mcp);
            command.env("EXEC_MCP_SOCKET", mcp_socket);
        } else {
            command.env_remove(exec_domain::mcp_registration::COMMAND_ENV);
            command.env_remove("EXEC_MCP_SOCKET");
        }
        let child = command.spawn().map_err(|_| engine_unavailable())?;
        *self.child.lock().map_err(|_| engine_unavailable())? = Some(child);
        Ok(())
    }

    pub(super) fn client(&self) -> Option<Arc<exec_daemon::client::DaemonClient>> {
        self.client.lock().ok()?.clone()
    }

    pub(super) fn clear_client(&self) {
        if let Ok(mut client) = self.client.lock() {
            if let Some(client) = client.take() {
                client.close();
            }
        }
    }

    fn owned_child_running(&self) -> bool {
        let Ok(mut child) = self.child.lock() else {
            return false;
        };
        let Some(child) = child.as_mut() else {
            return false;
        };
        child.try_wait().ok().flatten().is_none()
    }

    fn owned_child_exited(&self) -> bool {
        let Ok(mut child) = self.child.lock() else {
            return false;
        };
        child
            .as_mut()
            .and_then(|child| child.try_wait().ok())
            .flatten()
            .is_some()
    }

    pub(super) fn stop_owned_child(&self) {
        let child = self.child.lock().ok().and_then(|mut child| child.take());
        if let Some(child) = child {
            request_child_stop(&child);
        }
    }

    pub(super) fn stop_owned_child_and_wait(
        &self,
    ) -> Result<(), exec_domain::reliability::ServiceError> {
        let Some(mut child) = self.child.lock().ok().and_then(|mut child| child.take()) else {
            return Ok(());
        };
        request_child_stop(&child);
        if wait_for_child_exit(&mut child, OWNED_CHILD_STOP_GRACE) {
            return Ok(());
        }
        let _ = child.kill();
        wait_for_child_exit(&mut child, OWNED_CHILD_KILL_GRACE)
            .then_some(())
            .ok_or_else(engine_unavailable)
    }
}

fn classify_connection_error(error: DaemonClientError) -> ConnectionFailure {
    match error {
        DaemonClientError::Operation(error)
            if error.code == TerminalErrorCode::UnsupportedVersion =>
        {
            ConnectionFailure::Incompatible
        }
        DaemonClientError::Operation(_) | DaemonClientError::Transport(_) => {
            ConnectionFailure::Unavailable
        }
    }
}

fn request_child_stop(child: &std::process::Child) {
    #[cfg(unix)]
    unsafe {
        let _ = libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
    }
    #[cfg(not(unix))]
    {
        let _ = child.kill();
    }
}

fn wait_for_child_exit(child: &mut std::process::Child, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) => thread::sleep(CHILD_EXIT_POLL),
            Err(_) => return false,
        }
    }
    child.try_wait().ok().flatten().is_some()
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use exec_daemon::client::DaemonClientError;
    use exec_protocol::{TerminalError, TerminalErrorCode};

    use super::{classify_connection_error, ConnectionFailure};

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
}
