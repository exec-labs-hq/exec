use exec_daemon::client::DaemonClientError;

use crate::commands::DelegateCommand;
use crate::identity::DelegatedIdentity;

const DEADLINE_MS: i64 = 45_000;

/// Surface the daemon's stable machine code and concise message instead of a
/// generic "terminal error". The parent coding agent needs the code (for
/// example `invalid_role` or `agent_disabled`) to recover without guessing.
fn format_call_error(error: DaemonClientError) -> String {
    if let DaemonClientError::Operation(terminal) = &error {
        if let Some(service) = terminal.detail.get("service_error") {
            let code = service.get("code").and_then(|value| value.as_str());
            let message = service.get("message").and_then(|value| value.as_str());
            if let (Some(code), Some(message)) = (code, message) {
                return format!("error[{code}]: {message}");
            }
        }
    }
    error.to_string()
}

/// Performs one daemon call. Execd authorizes and shapes every payload again.
pub fn execute(identity: &DelegatedIdentity, command: DelegateCommand) -> Result<String, String> {
    let client =
        exec_daemon::client::connect_delegated(&identity.socket_path, &identity.capability)
            .map_err(|error| error.to_string())?;
    let result = client
        .call(
            command.operation(),
            command.payload(),
            &uuid::Uuid::new_v4().to_string(),
            DEADLINE_MS,
        )
        .map_err(format_call_error);
    client.close();
    result.and_then(|value| serde_json::to_string_pretty(&value).map_err(|error| error.to_string()))
}
