//! Canvas vs Editor surface ownership checks and legacy video migration target resolution.
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::errors::{OPEN_CANVAS_WITH_CANVAS_OPEN, OPEN_VIDEO_WITH_VIDEO_OPEN};
use crate::studio::{
    authority::Grant,
    deadline::Deadline,
    files::{self, Root},
    host::errors as host_errors,
    manifest,
    state::StudioState,
};

pub(super) fn manifest_has_video_timeline(manifest: &manifest::Manifest) -> bool {
    manifest.timeline.as_ref().is_some_and(Value::is_object)
}

pub(super) fn entry_is_video(root: Root, entry: &Value) -> bool {
    root.is_editor() || entry.get("surface").and_then(Value::as_str) == Some("editor")
}

pub(super) async fn resolve_existing_surface(
    state: &Arc<StudioState>,
    grant: &Grant,
    root: Root,
    slug: &str,
    entry: &Value,
    deadline: Deadline,
) -> Result<bool, ServiceError> {
    if entry_is_video(root, entry) {
        return Ok(true);
    }
    if entry.get("pages").is_some() {
        return Ok(false);
    }
    let checked_grant = grant.clone();
    let checked_slug = slug.to_owned();
    state
        .blocking(deadline, Duration::from_secs(12), move || {
            let directory = files::project(&checked_grant, root, &checked_slug)?;
            let parsed = manifest::read(&directory)?;
            Ok(manifest_has_video_timeline(&parsed))
        })
        .await
}

pub(super) fn enforce_surface_and_target_root(
    state: &StudioState,
    project_id: &str,
    grant: &Grant,
    found_root: Root,
    is_video_project: bool,
    want_video_tool: bool,
) -> Result<Root, ServiceError> {
    if !want_video_tool && is_video_project {
        return Err(ServiceError::new(
            "invalid_arguments",
            OPEN_VIDEO_WITH_VIDEO_OPEN,
            false,
        ));
    }
    if want_video_tool && !is_video_project {
        return Err(ServiceError::new(
            "invalid_arguments",
            OPEN_CANVAS_WITH_CANVAS_OPEN,
            false,
        ));
    }
    if !want_video_tool || found_root.is_editor() || grant.read_only {
        return Ok(found_root);
    }
    let pinned_at_legacy = state
        .projects
        .lock()
        .map_err(|_| host_errors::unavailable())?
        .get(project_id)
        .is_some_and(|proj| proj.root == found_root && !proj.idle());
    if pinned_at_legacy {
        Ok(found_root)
    } else {
        Ok(found_root.editor())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::studio::test_project;
    use serde_json::json;

    #[test]
    fn entry_and_manifest_surface_classifiers_distinguish_editor_and_legacy_videos() {
        assert!(entry_is_video(Root::EditorSaved, &json!({})));
        assert!(entry_is_video(Root::EditorDrafts, &json!({})));
        assert!(entry_is_video(Root::Saved, &json!({"surface": "editor"})));
        assert!(!entry_is_video(Root::Saved, &json!({"pages": []})));

        let base = json!({
            "schema": 1, "id": "cp_1", "title": "T",
            "createdAt": "2026-01-01T00:00:00Z", "engine": "exec-studio@1",
            "root": "0:0", "pages": [], "media": []
        });
        let canvas_manifest: manifest::Manifest = serde_json::from_value(base.clone()).unwrap();
        assert!(!manifest_has_video_timeline(&canvas_manifest));

        let mut with_tl = base;
        with_tl["timeline"] = json!({"tracks": [], "clips": []});
        let video_manifest: manifest::Manifest = serde_json::from_value(with_tl).unwrap();
        assert!(manifest_has_video_timeline(&video_manifest));

        let proj = test_project::project(std::path::PathBuf::from("/tmp/wt"), 1);
        assert_eq!(proj.root, Root::Saved);
    }
}
