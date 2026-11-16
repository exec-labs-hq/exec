//! Position and corner commit together, and survive restart through one small atomic file.

use super::{CompanionStore, Corner, Saved};
use std::path::Path;

impl CompanionStore {
    pub fn position(&self) -> Option<(i32, i32)> {
        self.position
            .lock()
            .ok()
            .and_then(|guard| guard.map(|saved| (saved.x, saved.y)))
    }

    pub(in crate::companion) fn corner(&self) -> Option<Corner> {
        self.position
            .lock()
            .ok()
            .and_then(|guard| guard.and_then(|saved| saved.corner))
    }

    pub(in crate::companion) fn placed(&self) -> Option<(i32, i32)> {
        self.placed.lock().ok().and_then(|guard| *guard)
    }

    pub(in crate::companion) fn set_placed(&self, at: Option<(i32, i32)>) {
        if let Ok(mut guard) = self.placed.lock() {
            *guard = at;
        }
    }

    pub(in crate::companion) fn remember_anchor(&self, at: (i32, i32), corner: Corner) {
        if let Ok(mut guard) = self.position.lock() {
            *guard = Some(Saved {
                x: at.0,
                y: at.1,
                corner: Some(corner),
            });
        }
    }

    /// Save the pill origin, adding back the room a menu took above it.
    pub fn remember_position(&self, at: (i32, i32)) {
        let offset = self.menu_offset();
        if let Ok(mut guard) = self.position.lock() {
            let corner = guard.and_then(|saved| saved.corner);
            *guard = Some(Saved {
                x: at.0,
                y: at.1 + offset,
                corner,
            });
        }
    }

    pub fn attach(&self, data_root: &Path) {
        let path = super::super::saved::FILE_NAME;
        let path = data_root.join(path);
        if let Some(saved) = super::super::saved::load(&path) {
            if let Ok(mut guard) = self.position.lock() {
                *guard = Some(saved);
            }
        }
        let _ = self.file.set(path);
    }

    /// Serialize disk writes without holding the position lock during I/O.
    pub fn save_position(&self) {
        let Some(path) = self.file.get() else {
            return;
        };
        let Ok(_saving) = self.save_lock.lock() else {
            return;
        };
        let Some(saved) = self.position.lock().ok().and_then(|guard| *guard) else {
            return;
        };
        if let Err(error) = super::super::saved::save(path, saved) {
            eprintln!(
                "[companion] could not save the pill position ({:?})",
                error.kind()
            );
        }
    }
}
