use crate::commands::DelegateCommand;
use crate::identity::DelegatedIdentity;

const DEADLINE_MS: i64 = 45_000;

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
        .map_err(|error| error.to_string());
    client.close();
    result.and_then(|value| serde_json::to_string_pretty(&value).map_err(|error| error.to_string()))
}
