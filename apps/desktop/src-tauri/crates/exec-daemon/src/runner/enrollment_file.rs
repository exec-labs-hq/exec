//! Cross-process enrollment generation and compare-and-replace persistence.

use std::io::ErrorKind;
use std::path::Path;

use super::enrollment::PersistedEnrollment;
use super::identity::ensure_runner_dir;
use crate::secrets_file::{read_private_file, write_private_atomic, FileLock};

const MAX_ENROLLMENT_BYTES: u64 = 32 * 1024;

impl PersistedEnrollment {
    pub fn load(data_root: &Path) -> Result<Option<Self>, String> {
        let path = data_root.join("runner/enrollment.json");
        match std::fs::symlink_metadata(&path) {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("enrollment_unreadable".into()),
            Ok(_) => {}
        }
        let raw =
            read_private_file(&path, MAX_ENROLLMENT_BYTES).map_err(|e| e.code().to_owned())?;
        serde_json::from_slice(&raw)
            .map(Some)
            .map_err(|_| "enrollment_corrupt".to_owned())
    }

    pub(super) fn with_lock<T>(
        data_root: &Path,
        operation: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let root = ensure_runner_dir(data_root)?;
        let _lock =
            FileLock::acquire(&root.join("enrollment.lock")).map_err(|e| e.code().to_owned())?;
        operation()
    }

    fn save(&self, data_root: &Path) -> Result<(), String> {
        let dir = ensure_runner_dir(data_root)?;
        let raw = serde_json::to_vec(self).map_err(|_| "enrollment_encode_failed".to_owned())?;
        write_private_atomic(&dir, &dir.join("enrollment.json"), &raw)
            .map_err(|e| e.code().to_owned())
    }

    pub(super) fn commit_claim(mut self, data_root: &Path) -> Result<Self, String> {
        Self::with_lock(data_root, || {
            let current = Self::load(data_root)?;
            if current
                .as_ref()
                .is_some_and(|record| !record.revoked && record.user_id != self.user_id)
            {
                exec_runtime_metrics::inc(
                    exec_runtime_metrics::SSH_RUNNER_ENROLLMENTS_TOTAL,
                    &[("outcome", "owner_conflict")],
                );
                tracing::warn!(target: "runner", code = "enrollment_owner_conflict", "runner claim refused");
                return Err("enrollment_owner_conflict".into());
            }
            self.enrollment_generation = current
                .map_or(0, |record| record.enrollment_generation)
                .checked_add(1)
                .ok_or("enrollment_generation_exhausted")?;
            self.save(data_root)?;
            Ok(self)
        })
    }

    pub(super) fn replace_if_current(
        &self,
        data_root: &Path,
        expected: &Self,
    ) -> Result<bool, String> {
        Self::with_lock(data_root, || {
            let current = Self::load(data_root)?;
            if !current.is_some_and(|record| record.current_matches(expected)) {
                return Ok(false);
            }
            self.save(data_root)?;
            Ok(true)
        })
    }

    pub(super) fn current_matches(&self, expected: &Self) -> bool {
        !self.revoked
            && self.enrollment_generation == expected.enrollment_generation
            && self.enrollment_id == expected.enrollment_id
            && self.lease_token == expected.lease_token
    }
}
