//! Explicit child ownership for development/isolated QA, service ownership for packaged Exec.
use super::{daemon_binary, engine_unavailable, exec_mcp_path, DaemonSupervisor};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

const OWNED_CHILD_STOP_GRACE: Duration = Duration::from_secs(5);
const OWNED_CHILD_KILL_GRACE: Duration = Duration::from_secs(1);
const CHILD_EXIT_POLL: Duration = Duration::from_millis(50);

impl DaemonSupervisor {
    pub(super) fn start_process(
        self: &Arc<Self>,
    ) -> Result<(), exec_domain::reliability::ServiceError> {
        if super::service::managed_background() {
            super::service::ensure(self)
        } else {
            self.spawn_owned()
        }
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
        self.require_open().ok()?;
        self.client.lock().ok()?.clone()
    }

    /// Returns the active client, waiting if a startup or reconnect is already in flight.
    pub(super) fn connected_client(
        self: &Arc<Self>,
    ) -> Result<Arc<exec_daemon::client::DaemonClient>, exec_domain::reliability::ServiceError>
    {
        self.require_open()?;
        if let Some(client) = self.client() {
            return Ok(client);
        }
        if self.reconnecting.load(std::sync::atomic::Ordering::Acquire) {
            let guard = self.lifecycle.lock().map_err(|_| engine_unavailable())?;
            if let Some(client) = self.client() {
                return Ok(client);
            }
            if !self.reconnecting.load(std::sync::atomic::Ordering::Acquire) {
                return Err(engine_unavailable());
            }
            drop(guard);
            if let Err(error) = self.start() {
                self.publish_failure_health(&error);
                return Err(error);
            }
            return self.client().ok_or_else(engine_unavailable);
        }
        self.reconnect_in_background();
        Err(engine_unavailable())
    }

    pub(super) fn clear_client(&self) {
        if let Ok(mut client) = self.client.lock() {
            if let Some(client) = client.take() {
                client.close();
            }
        }
    }

    pub(super) fn owned_child_running(&self) -> bool {
        let Ok(mut child) = self.child.lock() else {
            return false;
        };
        let Some(child) = child.as_mut() else {
            return false;
        };
        child.try_wait().ok().flatten().is_none()
    }

    pub(super) fn owned_child_exited(&self) -> bool {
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
        if super::service::managed_background() {
            return;
        }
        let child = self.child.lock().ok().and_then(|mut child| child.take());
        if let Some(child) = child {
            request_child_stop(&child);
        }
    }

    pub(super) fn stop_owned_child_and_wait(
        &self,
    ) -> Result<(), exec_domain::reliability::ServiceError> {
        if super::service::managed_background() {
            return super::service::restart(self);
        }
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
