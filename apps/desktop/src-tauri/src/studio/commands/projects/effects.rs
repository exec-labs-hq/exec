use std::sync::Arc;
use std::time::Duration;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::super::admission;
use crate::studio::{authority, files, host::errors, manifest, state::StudioState};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_reveal(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    slug: String,
    editor: Option<bool>,
) -> Result<Value, ServiceError> {
    effect(&webview, &state, thread_id, slug, editor, false).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_copy_path(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    slug: String,
    editor: Option<bool>,
) -> Result<Value, ServiceError> {
    effect(&webview, &state, thread_id, slug, editor, true).await
}

async fn effect(
    webview: &CallerWebview,
    state: &Arc<StudioState>,
    thread_id: String,
    slug: String,
    editor: Option<bool>,
    copy: bool,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(webview, state).await?;
    let grant = authority::authorize(state, &thread_id, deadline).await?;
    let checked = grant.clone();
    let checked_slug = slug.clone();
    let (resolved_root, directory) = state
        .blocking(deadline, Duration::from_secs(42), move || {
            resolve_saved_project(&checked, &checked_slug, editor)
        })
        .await?;
    let latest = authority::authorize(state, &thread_id, deadline).await?;
    authority::same_grant(&grant, &latest)?;
    let owner = state.clone();
    state
        .blocking(deadline, Duration::from_secs(42), move || {
            if files::project(&grant, resolved_root, &slug)? != directory {
                return Err(errors::invalid());
            }
            owner.require_epoch(grant.local_epoch)?;
            if copy {
                copy_text(directory.to_str().ok_or_else(errors::invalid)?)?;
            } else {
                tauri_plugin_opener::reveal_item_in_dir(&directory)
                    .map_err(|_| errors::unavailable())?;
            }
            owner.require_epoch(grant.local_epoch)?;
            Ok(())
        })
        .await?;
    Ok(json!({}))
}

fn resolve_saved_project(
    grant: &authority::Grant,
    slug: &str,
    editor: Option<bool>,
) -> Result<(files::Root, std::path::PathBuf), ServiceError> {
    match editor {
        Some(true) => match files::project(grant, files::Root::EditorSaved, slug) {
            Ok(path) => Ok((files::Root::EditorSaved, path)),
            Err(err) if err.code == files::project_missing().code => {
                let legacy = files::project(grant, files::Root::Saved, slug)?;
                if files::has_video_timeline(&manifest::read(&legacy)?) {
                    Ok((files::Root::Saved, legacy))
                } else {
                    Err(files::project_missing())
                }
            }
            Err(err) => Err(err),
        },
        Some(false) => {
            let path = files::project(grant, files::Root::Saved, slug)?;
            Ok((files::Root::Saved, path))
        }
        None => {
            let ed = files::project(grant, files::Root::EditorSaved, slug);
            let cv = files::project(grant, files::Root::Saved, slug);
            match (ed, cv) {
                (Ok(path), Err(err)) if err.code == files::project_missing().code => {
                    Ok((files::Root::EditorSaved, path))
                }
                (Err(err), Ok(path)) if err.code == files::project_missing().code => {
                    Ok((files::Root::Saved, path))
                }
                (Ok(_), Ok(_)) => Err(errors::invalid()),
                (Err(err), _) => Err(err),
                (_, Err(err)) => Err(err),
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn copy_text(value: &str) -> Result<(), ServiceError> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
    use objc2_foundation::NSString;
    let pasteboard = NSPasteboard::generalPasteboard();
    pasteboard.clearContents();
    if unsafe { pasteboard.setString_forType(&NSString::from_str(value), NSPasteboardTypeString) } {
        Ok(())
    } else {
        Err(errors::unavailable())
    }
}

#[cfg(not(target_os = "macos"))]
fn copy_text(_value: &str) -> Result<(), ServiceError> {
    Err(errors::unavailable())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_project_resolution_selects_editor_or_canvas_without_hardcoding_canvases() {
        let root = std::env::temp_dir().join(format!("studio-effects-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let worktree = root.join("exec/worktrees/repo-1/thread");
        std::fs::create_dir_all(&worktree).unwrap();
        let grant = authority::Grant {
            read_only: false,
            thread_id: "thread".into(),
            actor: "person:test".into(),
            local_epoch: 1,
            account_epoch: 1,
            worktree: worktree.clone(),
            roots: vec![root.to_string_lossy().into_owned()],
        };
        let write_manifest = |dir: &std::path::Path, id: &str, video: bool| {
            std::fs::create_dir_all(dir).unwrap();
            let mut m = json!({
                "schema": 1, "id": id, "title": "T", "createdAt": "2026-01-01T00:00:00Z",
                "engine": "exec-studio@1", "root": "0:0", "pages": [], "media": []
            });
            if video {
                m["timeline"] = json!({"tracks": [], "clips": []});
            }
            std::fs::write(dir.join("canvas.json"), m.to_string()).unwrap();
        };

        write_manifest(&worktree.join("editor/demo-vid"), "cp_vid1", true);
        write_manifest(&worktree.join("canvases/demo-canvas"), "cp_can1", false);

        assert_eq!(
            resolve_saved_project(&grant, "demo-vid", Some(true))
                .unwrap()
                .0,
            files::Root::EditorSaved
        );
        assert_eq!(
            resolve_saved_project(&grant, "demo-vid", None).unwrap().0,
            files::Root::EditorSaved
        );
        assert!(resolve_saved_project(&grant, "demo-canvas", Some(true)).is_err());
        assert_eq!(
            resolve_saved_project(&grant, "demo-canvas", Some(false))
                .unwrap()
                .0,
            files::Root::Saved
        );
        assert_eq!(
            resolve_saved_project(&grant, "demo-canvas", None)
                .unwrap()
                .0,
            files::Root::Saved
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
