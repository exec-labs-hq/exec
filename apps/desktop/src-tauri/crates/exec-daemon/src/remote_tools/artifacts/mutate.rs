//! Draft creation and immutable version writes/patches for headless `artifact_*` tools.

use std::collections::BTreeMap;
use std::fs;

use exec_domain::event_sink::EventScope;
use exec_domain::fs::scoped_remove_file;
use exec_domain::manifests::artifact::{
    ArtifactKind, ArtifactManifest, ArtifactVersionRecord, ArtifactVersionsLog, MANIFEST_FILE,
    VERSIONS_FILE,
};
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::{json, Map, Value};

use super::files_io;
use super::read::{req_str, sanitize_slug, unique_slug, validate_rel_path};
use super::ArtifactManager;
use crate::remote_tools::CallerScope;

const MAX_FILES: usize = 64;
const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES: usize = 5 * 1024 * 1024;

impl ArtifactManager {
    pub(super) fn create_draft(
        &self,
        scope: &CallerScope,
        create: &Map<String, Value>,
    ) -> Result<Value, ToolError> {
        let _guard = self.write_lock.lock().unwrap_or_else(|p| p.into_inner());
        let title = create
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.chars().count() <= 256)
            .ok_or_else(|| {
                ToolError::new(
                    ErrorCode::InvalidArguments,
                    "Provide a valid artifact title.",
                )
            })?;
        let root = self.draft_root(scope);
        let anchor = self.storage_root(scope, true);
        fs::create_dir_all(anchor).map_err(|_| files_io::invalid_path())?;
        let slug = unique_slug(&root, &sanitize_slug(title));
        let dir = root.join(&slug);
        let wiring = self.wiring_dir(scope, true, &slug);
        let now = chrono::Utc::now().to_rfc3339();
        let manifest = ArtifactManifest {
            schema: 1,
            id: format!("art_{}", uuid::Uuid::new_v4()),
            title: title.to_owned(),
            slug: slug.clone(),
            entry: None,
            created_at: now.clone(),
            updated_at: now.clone(),
            current_version: 0,
            files: Vec::new(),
            kind: ArtifactKind::Artifact,
            origin_conversation_id: scope.conversation_id.clone(),
            origin_turn_id: None,
        };
        files_io::write_json(anchor, &dir.join(MANIFEST_FILE), &manifest)?;
        files_io::write_json(
            anchor,
            &wiring.join(VERSIONS_FILE),
            &ArtifactVersionsLog::default(),
        )?;
        self.events.publish(
            EventScope::Everyone,
            "artifact://updated",
            json!({ "threadId": scope.thread_id, "artifactId": manifest.id }),
        );
        Ok(json!({
            "artifactId": manifest.id,
            "slug": slug,
            "title": title,
            "draft": true,
            "folder": format!("drafts/{slug}"),
            "updatedAt": now,
        }))
    }

    pub(super) fn mutate_files(
        &self,
        scope: &CallerScope,
        tool: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, ToolError> {
        let _guard = self.write_lock.lock().unwrap_or_else(|p| p.into_inner());
        let (draft, slug, dir, mut m) = self.locate(scope, req_str(args, "artifact")?)?;
        let anchor = self.storage_root(scope, draft);
        if m.files.len() > MAX_FILES {
            return Err(artifact_too_large());
        }
        let mut current = BTreeMap::new();
        let mut remaining = MAX_TOTAL_BYTES;
        for file in &m.files {
            let relative = validate_rel_path(file)?;
            let bytes = files_io::read(
                anchor,
                &dir.join(relative),
                remaining.min(MAX_FILE_BYTES) as u64,
            )?;
            remaining -= bytes.len();
            let text = String::from_utf8(bytes).map_err(|_| files_io::invalid_path())?;
            current.insert(file.clone(), text);
        }

        if tool == "artifact_write" {
            for s in args
                .get("delete")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                validate_rel_path(s)?;
                current.remove(s);
            }
            for (k, v) in args
                .get("files")
                .and_then(Value::as_object)
                .into_iter()
                .flatten()
            {
                let rel = validate_rel_path(k)?.to_string_lossy().replace('\\', "/");
                let txt = v
                    .as_str()
                    .filter(|t| t.len() <= MAX_FILE_BYTES)
                    .ok_or_else(|| {
                        ToolError::new(
                            ErrorCode::InvalidArguments,
                            "File content must be string <= 2 MiB.",
                        )
                    })?;
                current.insert(rel, txt.to_owned());
            }
            if let Some(t) = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                m.title = t.chars().take(256).collect();
            }
        } else {
            let path = validate_rel_path(req_str(args, "path")?)?
                .to_string_lossy()
                .replace('\\', "/");
            let mut body = current
                .get(&path)
                .cloned()
                .ok_or_else(|| ToolError::new(ErrorCode::NotFound, "Target file not found."))?;
            let edits = args
                .get("edits")
                .and_then(Value::as_array)
                .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, "edits required."))?;
            for edit in edits {
                let old_t = edit.get("oldText").and_then(Value::as_str).ok_or_else(|| {
                    ToolError::new(ErrorCode::InvalidArguments, "oldText required.")
                })?;
                let new_t = edit.get("newText").and_then(Value::as_str).ok_or_else(|| {
                    ToolError::new(ErrorCode::InvalidArguments, "newText required.")
                })?;
                if body.matches(old_t).count() != 1 {
                    return Err(ToolError::new(
                        ErrorCode::Conflict,
                        "Each oldText must match exactly once.",
                    ));
                }
                if body
                    .len()
                    .saturating_sub(old_t.len())
                    .saturating_add(new_t.len())
                    > MAX_FILE_BYTES
                {
                    return Err(artifact_too_large());
                }
                body = body.replacen(old_t, new_t, 1);
            }
            current.insert(path, body);
        }

        if current.len() > MAX_FILES
            || current.values().any(|text| text.len() > MAX_FILE_BYTES)
            || current.values().map(String::len).sum::<usize>() > MAX_TOTAL_BYTES
        {
            return Err(artifact_too_large());
        }

        let num = m
            .current_version
            .checked_add(1)
            .ok_or_else(artifact_too_large)?;
        let vid = format!("v{num}");
        let wiring = self.wiring_dir(scope, draft, &slug);
        let log_path = wiring.join(VERSIONS_FILE);
        let mut log: ArtifactVersionsLog =
            files_io::read_optional_json(anchor, &log_path)?.unwrap_or_default();
        let previous_files = std::mem::take(&mut m.files);
        m.files = current.keys().cloned().collect();
        m.entry = current
            .contains_key("index.html")
            .then(|| "index.html".to_owned())
            .or_else(|| m.files.first().cloned());
        m.current_version = num;
        m.updated_at = chrono::Utc::now().to_rfc3339();

        let summary: Vec<String> = args
            .get("summary")
            .and_then(Value::as_str)
            .unwrap_or("Updated artifact")
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .take(8)
            .map(str::to_owned)
            .collect();
        log.versions.push(ArtifactVersionRecord {
            id: vid.clone(),
            number: num,
            created_at: m.updated_at.clone(),
            summary: summary.clone(),
            entry: m.entry.clone().unwrap_or_default(),
            files: m.files.clone(),
        });
        let manifest_bytes = files_io::encode_json(&m)?;
        let log_bytes = files_io::encode_json(&log)?;
        let vdir = wiring.join("versions").join(&vid);
        for (rel, text) in &current {
            files_io::write(anchor, &vdir.join(rel), text.as_bytes())?;
        }
        for (rel, text) in &current {
            files_io::write(anchor, &dir.join(rel), text.as_bytes())?;
        }
        for removed in previous_files
            .iter()
            .filter(|file| !current.contains_key(*file))
        {
            let target = dir.join(validate_rel_path(removed)?);
            scoped_remove_file(anchor, files_io::relative(anchor, &target)?)
                .map_err(|_| files_io::invalid_path())?;
        }
        files_io::write(anchor, &log_path, &log_bytes)?;
        files_io::write(anchor, &dir.join(MANIFEST_FILE), &manifest_bytes)?;

        self.events.publish(
            EventScope::Everyone,
            "artifact://updated",
            json!({ "threadId": scope.thread_id, "artifactId": m.id, "version": vid }),
        );
        Ok(json!({
            "artifactId": m.id,
            "version": vid,
            "number": num,
            "files": m.files,
            "summary": summary,
        }))
    }
}

fn artifact_too_large() -> ToolError {
    ToolError::new(
        ErrorCode::InvalidArguments,
        "Artifact exceeds the file count or size limit.",
    )
}
