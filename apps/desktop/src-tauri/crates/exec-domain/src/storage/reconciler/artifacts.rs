use std::fs;
use std::path::Path;
use std::time::Instant;

use sha2::{Digest, Sha256};

use crate::paths::{PrivateRoots, VisibleRoots};
use crate::store::Store;

use super::RECONCILE_BUDGET;

pub(super) fn import_plan_draft(
    store: &Store,
    user_id: &str,
    plan_id: &str,
    root: &Path,
) -> Result<(), String> {
    if store.plan_draft(user_id, plan_id)?.is_some() {
        return Ok(());
    }
    let plans = root.join(".exec").join("plans");
    let Ok(entries) = fs::read_dir(plans) else {
        return Ok(());
    };
    let candidates = entries
        .flatten()
        .map(|entry| entry.path().join("plan.md"))
        .filter(|path| path.is_file())
        .collect::<Vec<_>>();
    if candidates.len() != 1 {
        return Ok(());
    }
    let body = fs::read_to_string(&candidates[0]).map_err(|error| error.to_string())?;
    if body.len() > 65_536 {
        return Err("legacy plan draft exceeds the supported size".into());
    }
    let digest: String = Sha256::digest(body.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    store.save_plan_draft(user_id, plan_id, &body, &digest, None)
}

pub(super) fn relocate_artifacts(
    store: &Store,
    visible: &VisibleRoots,
    private: &PrivateRoots,
    started: Instant,
) -> Result<(), String> {
    let old_root = visible.root.join("artifacts");
    for artifact in store.artifact_relocation_rows(&old_root)? {
        if started.elapsed() >= RECONCILE_BUDGET {
            break;
        }
        let source = Path::new(&artifact.storage_path);
        let source_is_regular_file = fs::symlink_metadata(source)
            .map(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
            .unwrap_or(false);
        if !source.starts_with(&old_root) || !source_is_regular_file {
            continue;
        }
        let owner = safe_component(&artifact.conversation_id);
        let directory = private.conversations.join(owner);
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let identity: String = artifact
            .id
            .chars()
            .filter(|character| character.is_ascii_alphanumeric())
            .take(8)
            .collect();
        if identity.len() != 8 {
            continue;
        }
        let timestamp = chrono::DateTime::from_timestamp(artifact.created_at, 0)
            .ok_or("artifact relocation timestamp is invalid")?
            .format("%Y-%m-%d-%H%M%S");
        let label = safe_component(artifact.label.as_deref().unwrap_or("tool-output"));
        let extension = match artifact.media_type.as_str() {
            "application/json" => "json",
            "text/markdown" => "md",
            "text/html" => "html",
            _ => "txt",
        };
        let destination = directory.join(format!("{timestamp}-{label}-{identity}.{extension}"));
        if !crate::storage::relocate::copy_verified_preserving_source(
            source,
            &destination,
            started,
            RECONCILE_BUDGET,
        )? {
            break;
        }
        if file_sha256(&destination)? != artifact.sha256 {
            let _ = fs::remove_file(&destination);
            return Err("artifact relocation checksum mismatch".into());
        }
        store.repoint_artifact(&artifact.id, &artifact.storage_path, &destination)?;
        fs::remove_file(source).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn file_sha256(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|error| error.to_string())?;
    let digest = Sha256::digest(bytes);
    Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn safe_component(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') {
                character
            } else {
                '-'
            }
        })
        .take(128)
        .collect()
}
