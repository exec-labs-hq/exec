use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use super::*;

pub(super) struct Fixture {
    pub(super) project: Arc<Project>,
}

impl Fixture {
    pub(super) fn new() -> Self {
        let directory =
            std::env::temp_dir().join(format!("studio-media-files-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        Self {
            project: crate::studio::test_project::project(directory.canonicalize().unwrap(), 1),
        }
    }

    pub(super) fn image(&self, media: &manifest::Media) -> PathBuf {
        self.project
            .directory
            .join("media")
            .join(&media.hash[..2])
            .join(format!("{}.{}", media.hash, media.ext))
    }

    pub(super) fn temporary(&self) -> Option<PathBuf> {
        let prefixes = self.project.directory.join("media").read_dir().ok()?;
        for prefix in prefixes.filter_map(Result::ok) {
            let Ok(entries) = prefix.path().read_dir() else {
                continue;
            };
            for entry in entries.filter_map(Result::ok) {
                if entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".studio-media-")
                {
                    return Some(entry.path());
                }
            }
        }
        None
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.project.directory);
    }
}

pub(super) fn png() -> &'static [u8] {
    include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/icons/icon.png"))
}

pub(super) fn destination(fixture: &Fixture) -> PathBuf {
    let hash = digest(&SHA1_FOR_LEGACY_USE_ONLY, png())
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    fixture
        .project
        .directory
        .join("media")
        .join(&hash[..2])
        .join(format!("{hash}.png"))
}
