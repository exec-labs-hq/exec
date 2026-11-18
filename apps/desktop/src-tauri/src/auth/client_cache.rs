//! One native cache shared by first-party windows; disk commits precede cache changes.
use super::client_file::ClientFile;
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Default)]
struct Cache {
    loaded: bool,
    token: Option<String>,
}

pub(super) struct ClientTokenCache {
    root: Option<PathBuf>,
    state: Mutex<Cache>,
}

impl ClientTokenCache {
    pub(super) fn new(root: Option<PathBuf>) -> Self {
        Self {
            root,
            state: Mutex::new(Cache::default()),
        }
    }

    pub(super) fn has_record(&self) -> bool {
        self.root
            .as_deref()
            .is_some_and(super::client_file::has_record)
    }

    pub(super) fn get(&self, host: &str) -> Result<Option<String>, String> {
        self.load_with(|| match &self.root {
            Some(root) => ClientFile::new(root, host).read(),
            None => Ok(None),
        })
    }

    pub(super) fn save(&self, host: &str, value: String) -> Result<(), String> {
        // Read first: automatic responses must not overwrite an unreadable record.
        self.get(host)?;
        self.save_with(value, |token| match &self.root {
            Some(root) => ClientFile::new(root, host).write(Some(token)),
            None => Ok(()),
        })
    }

    pub(super) fn clear(&self, host: Option<&str>) -> Result<(), String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "auth_storage_delete".to_string())?;
        // Invalidate the cache even if deletion fails. A tombstone means an
        // interrupted cleanup can never restore the previous credential.
        state.token = None;
        state.loaded = true;
        if self.root.is_some() && host.is_none() {
            return Err("auth_storage_delete".into());
        }
        if let (Some(root), Some(host)) = (&self.root, host) {
            ClientFile::new(root, host).clear()?;
        }
        Ok(())
    }

    pub(super) fn load_with(
        &self,
        read: impl FnOnce() -> Result<Option<String>, String>,
    ) -> Result<Option<String>, String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "auth_storage_read".to_string())?;
        if !state.loaded {
            state.token = read()?;
            state.loaded = true;
        }
        Ok(state.token.clone())
    }

    pub(super) fn save_with(
        &self,
        value: String,
        persist: impl FnOnce(&str) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "auth_storage_save".to_string())?;
        if state.loaded && state.token.as_deref() == Some(value.as_str()) {
            return Ok(());
        }
        persist(&value)?;
        state.token = Some(value);
        state.loaded = true;
        Ok(())
    }
}
