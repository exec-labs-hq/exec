//! A finished lesson is kept as an Explanation artifact among the results of the chat that taught it.
//!
//! Why: a lesson has no window of its own. The artifact store already lists, versions and opens a
//! chat's work in its own tab, and checks an Explanation's `board.json` before it becomes a version,
//! so the lesson becomes one more result, opened in a tab of the Console.
//! Like any work an agent makes, it starts as a draft: nothing lands in a repository unasked.

use std::collections::BTreeMap;
use std::sync::Arc;

use exec_daemon::wire::WireToolContext;
use exec_domain::manifests::artifact::ArtifactKind;
use exec_domain::manifests::explanation::{BOARD_FILE, BOARD_SCHEMA};
use exec_domain::reliability::ServiceError;
use serde_json::json;
use tauri::{AppHandle, Manager};

use super::grants::Finished;
use crate::artifacts::events::{emit_updated, ArtifactIdent};
use crate::artifacts::files::Root;
use crate::artifacts::operations::{
    create_artifact_of_kind, write_artifact_files_for_id, EditRequest,
};
use crate::artifacts::state::ArtifactState;

/// Used when the agent gave the lesson no title.
const UNTITLED: &str = "Lesson";

/// A kept lesson: enough to show it in its tab again.
#[derive(Clone, Debug)]
pub(super) struct SavedLesson {
    thread_id: String,
    ident: ArtifactIdent,
    title: String,
}

impl SavedLesson {
    #[cfg(test)]
    pub(super) fn sample(artifact_id: &str) -> Self {
        Self {
            thread_id: "thread".into(),
            ident: ArtifactIdent {
                artifact_id: artifact_id.into(),
                slug: "lesson".into(),
                draft: true,
            },
            title: "Loops".into(),
        }
    }

    /// What the Console needs to open it in a chat's results, once that chat is shown.
    pub(super) fn reference(&self) -> serde_json::Value {
        json!({
            "artifactId": self.ident.artifact_id,
            "slug": self.ident.slug,
            "title": self.title,
            "draft": self.ident.draft,
        })
    }
}

/// Save `lesson` for the conversation in `context`. The thread comes from the verified identity.
pub(super) fn save(
    app: &AppHandle,
    context: Option<&WireToolContext>,
    lesson: &Finished,
) -> Result<SavedLesson, ServiceError> {
    let state = app
        .try_state::<Arc<ArtifactState>>()
        .ok_or_else(|| ServiceError::new("unavailable", "Artifacts are not available.", true))?;
    let grant = crate::artifacts::mcp::provider::resolve_grant(&state, context)?;
    let title = lesson.title.as_deref().unwrap_or(UNTITLED);
    let created = create_artifact_of_kind(&grant, Root::Drafts, title, ArtifactKind::Explanation)?;
    let record = write_artifact_files_for_id(
        &grant,
        Root::Drafts,
        &created.slug,
        &created.artifact_id,
        &EditRequest {
            writes: &BTreeMap::from([(BOARD_FILE.to_owned(), board(lesson))]),
            deletes: &[],
            summary: Some("The lesson as it was taught."),
            title: None,
        },
    )?;
    let saved = SavedLesson {
        thread_id: grant.thread_id.clone(),
        ident: ArtifactIdent {
            artifact_id: created.artifact_id,
            slug: created.slug,
            draft: true,
        },
        title: created.title,
    };
    emit_updated(app, &saved.thread_id, &saved.ident, &record.id);
    Ok(saved)
}

/// The lesson as the Explanation's `board.json`.
fn board(lesson: &Finished) -> String {
    json!({ "schema": BOARD_SCHEMA, "steps": lesson.script }).to_string()
}

#[cfg(test)]
mod tests {
    use exec_domain::manifests::explanation_validate::validate_board;
    use serde_json::json;

    use super::super::grants::Grants;
    use super::board;

    #[test]
    fn a_finished_lesson_is_a_board_the_artifact_store_accepts() {
        let mut grants = Grants::default();
        grants.begin("c1", 1).unwrap();
        for id in ["intro", "detail"] {
            let step = json!({ "id": id, "say": "A loop repeats work.", "anchor": { "type": "board" },
                "ops": [{ "op": "text", "at": [0.5, 0.2], "text": "for i in 1...3" }] });
            grants.add_step("c1", step, Some("Loops"), 1).unwrap();
        }
        let lesson = grants.finish("c1", 1).unwrap();
        assert_eq!(lesson.title.as_deref(), Some("Loops"));
        let script = validate_board(board(&lesson).as_bytes()).unwrap();
        assert_eq!(script.steps.len(), 2);
    }
}
