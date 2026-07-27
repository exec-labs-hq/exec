#[cfg(test)]
use std::sync::Mutex;

pub trait CredentialStore: Send + Sync {
    fn get(&self) -> Result<Option<String>, String>;
    fn set(&self, value: &str) -> Result<(), String>;
    fn delete(&self) -> Result<(), String>;
}

pub struct SystemKeychain;
impl SystemKeychain {
    fn entry(&self) -> Result<keyring::Entry, String> {
        keyring::Entry::new("com.exec.app", "refresh-token")
            .map_err(|_| "credential store unavailable".into())
    }
}
impl CredentialStore for SystemKeychain {
    fn get(&self) -> Result<Option<String>, String> {
        match self.entry()?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("credential store unavailable".into()),
        }
    }
    fn set(&self, value: &str) -> Result<(), String> {
        self.entry()?
            .set_password(value)
            .map_err(|_| "credential store unavailable".into())
    }
    fn delete(&self) -> Result<(), String> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("credential store unavailable".into()),
        }
    }
}

#[cfg(test)]
pub struct FakeKeychain(pub Mutex<Option<String>>);
#[cfg(test)]
impl CredentialStore for FakeKeychain {
    fn get(&self) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn set(&self, v: &str) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(v.into());
        Ok(())
    }
    fn delete(&self) -> Result<(), String> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fake_store_replaces_and_deletes_atomically() {
        let store = FakeKeychain(Mutex::new(None));
        assert_eq!(store.get().unwrap(), None);
        store.set("first").unwrap();
        store.set("second").unwrap();
        assert_eq!(store.get().unwrap().as_deref(), Some("second"));
        store.delete().unwrap();
        assert_eq!(store.get().unwrap(), None);
    }
}
