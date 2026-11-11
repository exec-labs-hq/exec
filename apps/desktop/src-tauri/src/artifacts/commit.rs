//! The version commit engine behind every artifact mutation.
//!
//! Commit protocol (all under the per-artifact lock, which callers hold):
//! 1. Validate the whole request and compute the next file set. Nothing is written yet.
//! 2. Stage every file of the next version in `versions/.vN.tmp/`, then rename it to `versions/vN/`.
//! 3. Append the record to `versions.json`. This is the commit point.
//! 4. Apply the change to the live files and `artifact.json`.
//!
//! A crash after step 3 leaves the log ahead of the manifest. `State::load` repairs that
//! from the immutable snapshot before any later write builds on it.
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use exec_domain::manifests::artifact::ArtifactKind;
use exec_domain::manifests::explanation::BOARD_FILE;
use exec_domain::manifests::explanation_validate::validate_board;
use exec_domain::reliability::ServiceError;

use super::commit_paths::{
    checked_deletes, checked_writes, validate_spellings, write_unique_stage_file,
};
use super::files::durability::sync_directory;
use super::files::{
    directory, invalid, read_bytes, unavailable, validate_rel_path, write_checked_file,
    MAX_ARTIFACT_BYTES, MAX_FILES, MAX_FILE_BYTES, MAX_VERSIONS,
};

#[path = "materialize.rs"]
mod materialize;
use super::manifest::{
    now_rfc3339, read_manifest, read_versions, summary_lines, version_dir, write_manifest,
    write_versions, ArtifactManifest, ArtifactVersionRecord, ArtifactVersionsLog,
};

#[cfg(test)]
#[path = "storage_regression_tests.rs"]
mod storage_regression_tests;

/// Files and metadata changed by one version.
pub(crate) struct EditRequest<'a> {
    pub(crate) writes: &'a BTreeMap<String, String>,
    pub(crate) deletes: &'a [String],
    pub(crate) summary: Option<&'a str>,
    pub(crate) title: Option<&'a str>,
}

/// Canonical form of a relative path: the string stored in manifests and version records.
pub(super) fn canonical(rel: &Path) -> String {
    rel.to_string_lossy().replace('\\', "/")
}

/// An artifact's on-disk state, loaded and repaired under the artifact lock.
pub(super) struct State {
    pub(super) content: PathBuf,
    pub(super) wiring: PathBuf,
    pub(super) manifest: ArtifactManifest,
    pub(super) log: ArtifactVersionsLog,
}

impl State {
    pub(super) fn load(content: PathBuf, wiring: PathBuf) -> Result<Self, ServiceError> {
        let mut manifest = read_manifest(&content)?;
        let log = read_versions(&wiring)?;
        if let Some(last) = log
            .versions
            .last()
            .filter(|v| v.number > manifest.current_version)
        {
            repair(&content, &wiring, &mut manifest, last)?;
        }
        Ok(Self {
            content,
            wiring,
            manifest,
            log,
        })
    }

    /// Reads a live file as text.
    pub(super) fn read_text(&self, rel: &Path) -> Result<String, ServiceError> {
        let bytes = read_bytes(&self.content, rel, MAX_FILE_BYTES)?;
        String::from_utf8(bytes).map_err(|_| invalid("Target file is not UTF-8 text."))
    }

    pub(super) fn commit(
        self,
        request: &EditRequest,
    ) -> Result<ArtifactVersionRecord, ServiceError> {
        self.commit_with_entry(request, None)
    }

    pub(super) fn commit_with_entry(
        mut self,
        request: &EditRequest,
        restored_entry: Option<&str>,
    ) -> Result<ArtifactVersionRecord, ServiceError> {
        let writes = checked_writes(request.writes)?;
        let deletes = checked_deletes(request.deletes, &writes)?;
        let new_title = request.title.map(super::files::title).transpose()?;
        // An explanation's lesson is checked here, before anything is staged, so a script the
        // renderer cannot draw never becomes a version.
        if self.manifest.kind == ArtifactKind::Explanation {
            if let Some((_, _, board)) = writes.iter().find(|(name, _, _)| name == BOARD_FILE) {
                validate_board(board.as_bytes()).map_err(|message| invalid(&message))?;
            }
        }

        let mut files: BTreeSet<String> = self.manifest.files.iter().cloned().collect();
        for (name, _) in &deletes {
            if !files.remove(name) {
                return Err(invalid("A file to delete is not part of this artifact."));
            }
        }
        files.extend(writes.iter().map(|(name, _, _)| name.clone()));
        if files.is_empty() || files.len() > MAX_FILES {
            return Err(invalid("An artifact needs between 1 and 64 files."));
        }
        let files: Vec<String> = files.into_iter().collect();
        validate_spellings(&self.manifest.files, &files)?;
        self.check_total_size(&files, &writes)?;
        materialize::validate_layout(&self.content, &self.manifest.files, &files)?;
        let entry = match restored_entry {
            Some(name) => {
                let rel = validate_rel_path(name)?;
                if name == "index.html" && !files.iter().any(|file| file.ends_with(".html")) {
                    None // Existing history represents versions without HTML using this sentinel.
                } else if canonical(&rel) != name
                    || !files.iter().any(|file| file == name)
                    || !name.ends_with(".html")
                {
                    return Err(invalid("The restored version has an invalid entry page."));
                } else {
                    Some(name.to_owned())
                }
            }
            None => pick_entry(&files, self.manifest.entry.as_deref()),
        };

        let number = self
            .manifest
            .current_version
            .max(self.log.versions.last().map_or(0, |v| v.number))
            + 1;
        let id = format!("v{number}");
        self.stage_version(&id, &files, &writes)?;

        let now = now_rfc3339();
        let record = ArtifactVersionRecord {
            id,
            number,
            created_at: now.clone(),
            summary: summary_lines(request.summary, number),
            entry: entry.clone().unwrap_or_else(|| "index.html".to_owned()),
            files: files.clone(),
        };
        self.log.versions.push(record.clone());
        let pruned: Vec<String> = if self.log.versions.len() > MAX_VERSIONS {
            let excess = self.log.versions.len() - MAX_VERSIONS;
            self.log.versions.drain(..excess).map(|v| v.id).collect()
        } else {
            Vec::new()
        };
        write_versions(&self.wiring, &self.log)?; // commit point

        materialize::remove_obsolete_files(&self.content, &self.manifest.files, &files)?;
        for (_, rel, content) in &writes {
            write_checked_file(&self.content, rel, content.as_bytes())?;
        }
        self.manifest.files = files;
        self.manifest.entry = entry;
        self.manifest.current_version = number;
        self.manifest.updated_at = now;
        if let Some(title) = new_title {
            self.manifest.title = title.to_owned();
        }
        write_manifest(&self.content, &self.manifest)?;

        // Best effort: an unreferenced old snapshot is only wasted space.
        for id in pruned {
            if let Ok(snapshot) = version_dir(&self.wiring, &id) {
                let _ = super::transfer::remove_tree(&snapshot);
            }
        }
        Ok(record)
    }

    fn check_total_size(
        &self,
        files: &[String],
        writes: &[(String, PathBuf, &str)],
    ) -> Result<(), ServiceError> {
        let total: usize = files
            .iter()
            .map(
                |name| match writes.iter().find(|(written, _, _)| written == name) {
                    Some((_, _, content)) => content.len(),
                    None => std::fs::symlink_metadata(self.content.join(name))
                        .map_or(0, |meta| meta.len() as usize),
                },
            )
            .sum();
        if total > MAX_ARTIFACT_BYTES {
            return Err(invalid(
                "Artifact is too large. Keep it under 5 MiB in total.",
            ));
        }
        Ok(())
    }

    /// Builds the complete next version in a scratch folder, then publishes it with one rename.
    fn stage_version(
        &self,
        id: &str,
        files: &[String],
        writes: &[(String, PathBuf, &str)],
    ) -> Result<(), ServiceError> {
        let versions = self.wiring.join("versions");
        let scratch = versions.join(format!(".{id}.tmp"));
        let staged = (|| {
            let _ = std::fs::remove_dir_all(&scratch);
            let scratch = directory(&scratch, true)?;
            for name in files {
                let rel = validate_rel_path(name)?;
                let bytes = match writes.iter().find(|(written, _, _)| written == name) {
                    Some((_, _, content)) => content.as_bytes().to_vec(),
                    None => read_bytes(&self.content, &rel, MAX_FILE_BYTES)?,
                };
                write_unique_stage_file(&scratch, &rel, &bytes)?;
            }
            Ok::<(), ServiceError>(())
        })();
        let published = staged.and_then(|()| {
            // A folder with this id that the log does not reference is debris from a crashed attempt.
            let _ = std::fs::remove_dir_all(versions.join(id));
            std::fs::rename(&scratch, versions.join(id)).map_err(|_| unavailable())?;
            sync_directory(&versions);
            Ok(())
        });
        if published.is_err() {
            let _ = std::fs::remove_dir_all(&scratch);
        }
        published
    }
}

/// Re-materializes the live files from the newest recorded version.
fn repair(
    content: &Path,
    wiring: &Path,
    manifest: &mut ArtifactManifest,
    record: &ArtifactVersionRecord,
) -> Result<(), ServiceError> {
    let snapshot = version_dir(wiring, &record.id)?;
    materialize::remove_obsolete_files(content, &manifest.files, &record.files)?;
    for name in &record.files {
        let rel = validate_rel_path(name)?;
        write_checked_file(content, &rel, &read_bytes(&snapshot, &rel, MAX_FILE_BYTES)?)?;
    }
    manifest.files = record.files.clone();
    manifest.entry = Some(record.entry.clone()).filter(|entry| record.files.contains(entry));
    manifest.current_version = record.number;
    manifest.updated_at = record.created_at.clone();
    write_manifest(content, manifest)
}

/// `index.html` wins; otherwise keep the current entry while it exists, else the first HTML file.
fn pick_entry(files: &[String], current: Option<&str>) -> Option<String> {
    if files.iter().any(|name| name == "index.html") {
        return Some("index.html".to_owned());
    }
    current
        .filter(|entry| files.iter().any(|name| name == entry))
        .map(str::to_owned)
        .or_else(|| files.iter().find(|name| name.ends_with(".html")).cloned())
}
