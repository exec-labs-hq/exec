//! OS callbacks capture bounded metadata only. The renderer gets a one-use token.
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;

use crate::studio::host::errors;

struct Drop {
    paths: Vec<PathBuf>,
    epoch: u64,
    at: Instant,
}
#[derive(Default)]
pub(crate) struct DropRegistry {
    entries: Mutex<HashMap<String, Drop>>,
}
impl DropRegistry {
    pub(crate) fn capture(&self, paths: Vec<PathBuf>, epoch: u64) -> Result<String, ServiceError> {
        if paths.is_empty()
            || paths.len() > 64
            || paths.iter().any(|path| {
                !path.is_absolute() || path.to_str().is_none_or(|name| name.len() > 4_096)
            })
        {
            return Err(errors::invalid());
        }
        let mut entries = self.entries.lock().map_err(|_| errors::unavailable())?;
        entries.retain(|_, entry| entry.at.elapsed() < Duration::from_secs(30));
        if entries.len() >= 16 {
            return Err(errors::busy());
        }
        let token = uuid::Uuid::new_v4().to_string();
        entries.insert(
            token.clone(),
            Drop {
                paths,
                epoch,
                at: Instant::now(),
            },
        );
        Ok(token)
    }

    pub(crate) fn take(&self, token: &str, epoch: u64) -> Result<Vec<PathBuf>, ServiceError> {
        let mut entries = self.entries.lock().map_err(|_| errors::unavailable())?;
        entries.retain(|_, entry| entry.at.elapsed() < Duration::from_secs(30));
        if entries.get(token).is_none_or(|entry| entry.epoch != epoch) {
            return Err(errors::invalid());
        }
        entries
            .remove(token)
            .map(|entry| entry.paths)
            .ok_or_else(errors::invalid)
    }

    pub(crate) fn fence(&self) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.clear();
        }
    }
}
