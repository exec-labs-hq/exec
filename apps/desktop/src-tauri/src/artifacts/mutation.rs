//! A path may be reused after publication; mutation authority belongs to its captured identity.
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::files::{content_dir, not_found, ArtifactGrant, Root};
use super::manifest::read_manifest;

pub(super) struct MutationTarget {
    content: PathBuf,
    id: String,
}

impl MutationTarget {
    pub(super) fn capture(
        grant: &ArtifactGrant,
        root: Root,
        slug: &str,
        expected_id: Option<&str>,
    ) -> Result<Self, ServiceError> {
        let content = content_dir(grant, root, slug)?;
        let manifest = read_manifest(&content)?;
        if expected_id.is_some_and(|id| id != manifest.id) {
            return Err(not_found());
        }
        Ok(Self {
            content,
            id: manifest.id,
        })
    }

    /// Check before loading repairable state or performing any filesystem effects.
    pub(super) fn with_lock<T>(
        self,
        action: impl FnOnce(&Path) -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        super::lock::with_lock(&self.content, || {
            if read_manifest(&self.content)?.id != self.id {
                return Err(not_found());
            }
            action(&self.content)
        })
    }
}

#[cfg(test)]
#[path = "mutation_identity_tests.rs"]
mod tests;
