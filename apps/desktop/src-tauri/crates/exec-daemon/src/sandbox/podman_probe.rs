//! Confirm the container-local inference endpoint can reach its mounted Unix relay.

use std::process::Command;
use std::time::Duration;

use exec_domain::common::bounded_command::run_bounded;

use super::super::preflight::SandboxError;
use super::super::proxy::CONTAINER_INFERENCE_PORT;

const READY_WAIT: Duration = Duration::from_secs(4);
const READY_CHECK: &str = r#"
import socket
import sys
import time

address = ("127.0.0.1", int(sys.argv[1]))
deadline = time.monotonic() + 2.5
while time.monotonic() < deadline:
    try:
        with socket.create_connection(address, timeout=0.25) as connection:
            connection.sendall(b"GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            with connection.makefile("rb") as response:
                if response.readline(64).startswith(b"HTTP/1.1 401 "):
                    sys.exit(0)
    except OSError:
        pass
    time.sleep(0.05)
sys.exit(1)
"#;

pub(super) fn verify(container_id: &str) -> Result<(), SandboxError> {
    let port = CONTAINER_INFERENCE_PORT.to_string();
    let mut command = Command::new("podman");
    command.args([
        "exec",
        container_id,
        "/usr/bin/python3",
        "-I",
        "-c",
        READY_CHECK,
        &port,
    ]);
    if run_bounded(command, READY_WAIT, 4096).is_ok_and(|output| output.is_success()) {
        return Ok(());
    }
    tracing::warn!(target: "sandbox", code = "inference_relay_not_ready", "Sandbox inference relay did not become ready");
    Err(SandboxError::Execution(
        "The sandbox inference relay could not start.".into(),
    ))
}
