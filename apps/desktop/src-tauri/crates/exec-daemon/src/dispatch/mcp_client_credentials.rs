//! The installed relay owns its credential; the daemon receives no keychain authority.
use std::path::PathBuf;

pub(super) fn relay_path() -> Result<PathBuf, ()> {
    let executable = std::env::current_exe().map_err(|_| ())?;
    let directory = executable.parent().ok_or(())?;
    // Cargo's test executable lives under debug/deps; the installed relay lives
    // beside execd in both development and the signed application bundle.
    #[cfg(test)]
    let directory = if directory.file_name().is_some_and(|name| name == "deps") {
        directory.parent().ok_or(())?
    } else {
        directory
    };
    let path = directory.join("exec-mcp").canonicalize().map_err(|_| ())?;
    if !path.is_file() {
        return Err(());
    }
    Ok(path)
}

#[path = "mcp_client_credentials/helper.rs"]
mod helper;

pub(super) fn save(service: &str, account: &str, password: &str) -> Result<(), ()> {
    if service != exec_mcp_protocol::external::CREDENTIAL_SERVICE {
        return Err(());
    }
    helper::write(&relay_path()?, account, password)
}

pub(super) fn delete(service: &str, account: &str) {
    if service == exec_mcp_protocol::external::CREDENTIAL_SERVICE {
        if let Ok(relay) = relay_path() {
            helper::delete(&relay, account);
        }
    }
}
