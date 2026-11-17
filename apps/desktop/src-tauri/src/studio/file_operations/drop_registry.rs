//! OS callbacks capture bounded metadata only. The renderer gets a one-use token.
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;

use crate::studio::{
    host::errors,
    media_registry::{MAX_IMPORT_FILES, MAX_PATH_BYTES},
};

const MAX_WINDOW_DRAGS: usize = 16;

struct Drop {
    paths: Vec<PathBuf>,
    epoch: u64,
    at: Instant,
}

struct WindowDrag {
    last_emit: Option<Instant>,
}

#[derive(Default)]
pub(crate) struct DropRegistry {
    entries: Mutex<HashMap<String, Drop>>,
    drags: Mutex<HashMap<String, WindowDrag>>,
}

impl DropRegistry {
    pub(crate) fn capture(&self, paths: Vec<PathBuf>, epoch: u64) -> Result<String, ServiceError> {
        if paths.is_empty()
            || paths.len() > MAX_IMPORT_FILES
            || paths.iter().any(|path| {
                !path.is_absolute() || path.to_str().is_none_or(|name| name.len() > MAX_PATH_BYTES)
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

    /// Non-blocking per-window drag enter from an OS callback (`try_lock` only).
    pub(crate) fn drag_enter(&self, window_label: &str, valid: bool, now: Instant) -> bool {
        let Ok(mut drags) = self.drags.try_lock() else {
            return false;
        };
        if !valid {
            drags.remove(window_label);
            return false;
        }
        if !drags.contains_key(window_label) && drags.len() >= MAX_WINDOW_DRAGS {
            if let Some(oldest) = drags
                .iter()
                .min_by_key(|(_, drag)| drag.last_emit)
                .map(|(label, _)| label.clone())
            {
                drags.remove(&oldest);
            }
        }
        drags.insert(
            window_label.to_owned(),
            WindowDrag {
                last_emit: Some(now),
            },
        );
        true
    }

    /// Non-blocking per-window drag hover throttle using monotonic `Instant`s.
    pub(crate) fn drag_over(&self, window_label: &str, now: Instant, throttle: Duration) -> bool {
        let Ok(mut drags) = self.drags.try_lock() else {
            return false;
        };
        let Some(drag) = drags.get_mut(window_label) else {
            return false;
        };
        if drag
            .last_emit
            .is_some_and(|last| now.saturating_duration_since(last) < throttle)
        {
            return false;
        }
        drag.last_emit = Some(now);
        true
    }

    /// Non-blocking per-window drag clear when a drag leaves or drops on `window_label`.
    pub(crate) fn drag_leave(&self, window_label: &str) {
        if let Ok(mut drags) = self.drags.try_lock() {
            drags.remove(window_label);
        }
    }

    pub(crate) fn fence(&self) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.clear();
        }
        if let Ok(mut drags) = self.drags.lock() {
            drags.clear();
        }
    }
}
