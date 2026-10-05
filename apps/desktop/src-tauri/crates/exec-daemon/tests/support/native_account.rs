//! Process-private secure-store fixture for the native account publication path.
//! Integration libraries are built without cfg(test); production IPC cannot attest
//! an account, so this fixture invokes the trusted native publisher before boot.

use std::any::Any;
use std::collections::BTreeMap;
use std::path::Path;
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
    static INSTALLED: OnceLock<()> = OnceLock::new();
    INSTALLED
        .get_or_init(|| keyring::set_default_credential_builder(Box::new(FixtureStore::default())));
    exec_daemon::accounts::publish_native_account(root, Some(user_id))
        .expect("native fixture must publish its account before channel authentication");
}
