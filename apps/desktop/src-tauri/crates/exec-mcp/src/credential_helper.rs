//! Native approval writes through the executable that will later read the item.
//! Secrets arrive only on the parent's private pipe; no helper mode returns them.
use std::{ffi::OsString, io::Read};

use exec_mcp_protocol::external::{valid_id, CREDENTIAL_SERVICE};

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Operation {
    Write(String),
    Delete(String),
}

pub(crate) fn parse(args: &[OsString]) -> Result<Option<Operation>, String> {
    let flags = ["--credential-write", "--credential-delete"];
    if !args.iter().any(|arg| flags.iter().any(|flag| arg == flag)) {
        return Ok(None);
    }
    let invalid = || "Invalid Exec credential operation.".to_owned();
    if args.len() != 2 {
        return Err(invalid());
    }
    let id = args[1]
        .to_str()
        .filter(|id| valid_id(id))
        .ok_or_else(invalid)?;
    if args[0] == flags[0] {
        Ok(Some(Operation::Write(id.into())))
    } else if args[0] == flags[1] {
        Ok(Some(Operation::Delete(id.into())))
    } else {
        Err(invalid())
    }
}

trait Writer {
    fn write(&self, id: &str, secret: &str) -> Result<(), ()>;
    fn delete(&self, id: &str) -> Result<(), ()>;
}

struct OsWriter;
impl Writer for OsWriter {
    fn write(&self, id: &str, secret: &str) -> Result<(), ()> {
        keyring::Entry::new(CREDENTIAL_SERVICE, id)
            .and_then(|entry| entry.set_password(secret))
            .map_err(|_| ())
    }
    fn delete(&self, id: &str) -> Result<(), ()> {
        // Revocation is already durable. Cleanup cannot ask a person to unlock
        // their device, including after a development binary has been rebuilt.
        #[cfg(target_os = "macos")]
        let _interaction =
            security_framework::os::macos::keychain::SecKeychain::disable_user_interaction()
                .map_err(|_| ())?;
        match keyring::Entry::new(CREDENTIAL_SERVICE, id)
            .and_then(|entry| entry.delete_credential())
        {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(()),
        }
    }
}

pub(crate) fn run(operation: Operation) -> Result<(), String> {
    execute(operation, std::io::stdin().lock(), &OsWriter)
        .map_err(|()| "Exec could not update this connection's credential.".into())
}

fn execute(operation: Operation, input: impl Read, store: &impl Writer) -> Result<(), ()> {
    match operation {
        Operation::Write(id) => {
            let mut bytes = Vec::new();
            input.take(257).read_to_end(&mut bytes).map_err(|_| ())?;
            let secret = std::str::from_utf8(&bytes).map_err(|_| ())?;
            if !crate::external::valid_secret(secret) {
                return Err(());
            }
            store.write(&id, secret)
        }
        Operation::Delete(id) => store.delete(&id),
    }
}

#[cfg(test)]
#[path = "credential_helper_tests.rs"]
mod tests;
