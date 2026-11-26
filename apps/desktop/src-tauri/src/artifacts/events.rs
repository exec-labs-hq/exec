//! Change notifications from the artifact subsystem to the Console.
//!
//! Every payload carries the stable `artifactId` and the `draft` flag, so a listener can tell a
//! draft from a saved artifact with the same folder name.
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter};

use super::model::ArtifactRef;

const CONSOLE: &str = "console";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtifactIdent {
    pub(crate) artifact_id: String,
    pub(crate) slug: String,
    pub(crate) draft: bool,
}

fn emit(
    app: &AppHandle,
    event: &str,
    thread_id: &str,
    ident: &ArtifactIdent,
    extra: serde_json::Value,
) {
    // Without a conversation there is no tab to update. A missed notification is also harmless:
    // the next open reads the files again.
    if thread_id.is_empty() {
        return;
    }
    let mut payload = json!({ "threadId": thread_id, "artifactId": ident.artifact_id, "slug": ident.slug, "draft": ident.draft });
    if let (Some(base), Some(more)) = (payload.as_object_mut(), extra.as_object()) {
        base.extend(more.clone());
    }
    let _ = app.emit_to(CONSOLE, event, payload);
}

pub(crate) fn emit_updated(
    app: &AppHandle,
    thread_id: &str,
    ident: &ArtifactIdent,
    version_id: &str,
) {
    emit(
        app,
        "artifact://updated",
        thread_id,
        ident,
        json!({ "versionId": version_id }),
    );
}

pub(crate) fn emit_renamed(app: &AppHandle, thread_id: &str, artifact: &ArtifactRef) {
    crate::studio::popout::emit_studio(
        app,
        "artifact://renamed",
        json!({
            "threadId": thread_id, "artifactId": artifact.artifact_id,
            "slug": artifact.slug, "draft": artifact.draft, "title": artifact.title,
        }),
    );
}

/// A web link the person followed in artifact page `label`; the Console opens it in its browser.
pub(crate) fn emit_page_link(app: &AppHandle, label: &str, url: &str) {
    let _ = app.emit_to(
        CONSOLE,
        "artifact://open-link",
        json!({ "label": label, "url": url }),
    );
}

/// A download from artifact page `label` ended. Only the file name leaves Rust, never the path.
pub(crate) fn emit_page_download(app: &AppHandle, label: &str, file_name: &str, ok: bool) {
    let _ = app.emit_to(
        CONSOLE,
        "artifact://download",
        json!({ "label": label, "fileName": file_name, "ok": ok }),
    );
}

pub(crate) fn emit_agent_opened(
    app: &AppHandle,
    thread_id: &str,
    ident: &ArtifactIdent,
    title: &str,
) {
    emit(
        app,
        "artifact://agent-opened",
        thread_id,
        ident,
        json!({ "title": title }),
    );
}
