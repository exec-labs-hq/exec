//! Process-private secure-store fixture for the native account publication path.
//! Integration libraries are built without cfg(test); production IPC cannot attest
//! an account, so this fixture invokes the trusted native publisher before boot.

use std::any::Any;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use keyring::credential::{Credential, CredentialApi, CredentialBuilderApi, CredentialPersistence};

type Key = (Option<String>, String, String);
type Records = Arc<Mutex<BTreeMap<Key, Vec<u8>>>>;

#[derive(Default)]
struct FixtureStore(Records);
struct FixtureCredential {
    records: Records,
    key: Key,
}

impl CredentialBuilderApi for FixtureStore {
    fn build(
        &self,
        target: Option<&str>,
        service: &str,
        user: &str,
    ) -> keyring::Result<Box<Credential>> {
        Ok(Box::new(FixtureCredential {
            records: self.0.clone(),
            key: (target.map(str::to_owned), service.into(), user.into()),
        }))
    }
    fn as_any(&self) -> &dyn Any {
        self
    }
    fn persistence(&self) -> CredentialPersistence {
        CredentialPersistence::ProcessOnly
    }
}

impl CredentialApi for FixtureCredential {
    fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
        assert!(secret.len() <= 1024, "fixture record must stay bounded");
        self.records
            .lock()
            .unwrap()
            .insert(self.key.clone(), secret.to_vec());
        Ok(())
    }
    fn get_secret(&self) -> keyring::Result<Vec<u8>> {
        self.records
            .lock()
            .unwrap()
            .get(&self.key)
            .cloned()
            .ok_or(keyring::Error::NoEntry)
    }
    fn delete_credential(&self) -> keyring::Result<()> {
        self.records
            .lock()
            .unwrap()
            .remove(&self.key)
            .map(|_| ())
            .ok_or(keyring::Error::NoEntry)
    }
    fn as_any(&self) -> &dyn Any {
        self
    }
}

pub fn initialize(root: &Path, user_id: &str) {
    isolate_memory_child();
    static INSTALLED: OnceLock<()> = OnceLock::new();
    INSTALLED
        .get_or_init(|| keyring::set_default_credential_builder(Box::new(FixtureStore::default())));
    exec_daemon::accounts::publish_native_account(root, Some(user_id))
        .expect("native fixture must publish its account before channel authentication");
}

fn locate_exec_memoryd() -> PathBuf {
    exec_daemon::memory::resolve_workspace_binary("exec-memoryd", None)
}

pub fn isolate_memory_child() {
    use std::os::unix::fs::PermissionsExt;
    static BINARY: OnceLock<tempfile::TempDir> = OnceLock::new();
    BINARY.get_or_init(|| {
        let fixture = tempfile::tempdir().expect("memory binary fixture");
        let binary = locate_exec_memoryd();
        assert!(binary.is_file(), "build exec-memoryd before boot integration tests");
        let quoted = binary.to_str().unwrap().replace('\'', "'\\''");
        let wrapper = fixture.path().join("isolated-memoryd");
        // Only the fixed launcher is interpreted. All child arguments remain
        // separately quoted, including data roots containing spaces.
        std::fs::write(
            &wrapper,
            format!("#!/bin/sh\nmkdir -p \"$2/home\"\nexec '{quoted}' \"$@\" --notes-root \"$2/notes\" --home-dir \"$2/home\"\n"),
        ).unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o700)).unwrap();
        std::env::set_var("EXEC_MEMORYD_BINARY", wrapper);
        fixture
    });
}
