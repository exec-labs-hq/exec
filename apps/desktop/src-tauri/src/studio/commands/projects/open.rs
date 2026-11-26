use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tauri::State;

use super::admission;
use crate::studio::authority_observation::AuthorityPass;
use crate::studio::{authority, project_access, state::StudioState};

#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_open(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    slug: String,
    client_id: String,
    state_vector: Option<String>,
    draft: Option<bool>,
    editor_project_id: Option<String>,
    editor: Option<bool>,
) -> Result<Value, ServiceError> {
    let started = std::time::Instant::now();
    let result = async {
        let mut observation = project_access::OpeningObservation::begin();
        let authority_observation = observation.authority();
        let (deadline, _admission) = admission(&webview, &state).await?;
        observation.admission_finished();
        let grant = authority::authorize_readable_observed(
            &state,
            &thread_id,
            deadline,
            authority_observation.pass(AuthorityPass::Initial),
        )
        .await?;
        observation.mark();
        let before_effect = |deadline| {
            let state = state.inner().clone();
            let expected = grant.clone();
            let authority_observation = authority_observation.clone();
            async move {
                let current = authority::authorize_readable_observed(
                    &state,
                    &expected.thread_id,
                    deadline,
                    authority_observation.pass(AuthorityPass::BeforeEffect),
                )
                .await?;
                authority::same_grant(&expected, &current)
            }
        };
        let root = crate::studio::files::Root::from_draft_flag(draft);
        let root = if editor_project_id.is_some() || editor == Some(true) {
            root.editor()
        } else {
            root
        };
        if !root.is_editor() {
            let checked_grant = grant.clone();
            let checked_slug = slug.clone();
            state
                .blocking(deadline, std::time::Duration::from_secs(42), move || {
                    let directory =
                        crate::studio::files::project(&checked_grant, root, &checked_slug)?;
                    let manifest = crate::studio::manifest::read(&directory)?;
                    ensure_canvas_surface(&manifest)
                })
                .await?;
        }
        let opened = project_access::open_checked(
            &state,
            &grant,
            project_access::OpenTarget {
                root,
                slug: &slug,
                editor_project_id: editor_project_id.as_deref(),
                observation: &mut observation,
            },
            &client_id,
            state_vector.as_deref(),
            deadline,
            before_effect,
        )
        .await?;
        let (current, _) = authority::project_readable_observed(
            &state,
            &opened.project.id,
            Some(&client_id),
            deadline,
            &authority_observation,
        )
        .await?;
        if !Arc::ptr_eq(&current, &opened.project) {
            return Err(crate::studio::host::errors::unavailable());
        }
        observation.emit();
        Ok(opened.value)
    }
    .await;
    result.inspect_err(|error: &ServiceError| {
        tracing::warn!(
            target: "canvas-open",
            code = %error.code,
            retryable = error.retryable,
            elapsed_ms = started.elapsed().as_millis() as u64,
            "canvas project open failed"
        );
    })
}

fn ensure_canvas_surface(manifest: &crate::studio::manifest::Manifest) -> Result<(), ServiceError> {
    if crate::studio::files::has_video_timeline(manifest) {
        return Err(ServiceError::new(
            "invalid_arguments",
            "Open this video in Editor.",
            false,
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parse_manifest(timeline: Option<Value>) -> crate::studio::manifest::Manifest {
        let mut raw = json!({
            "schema": 1, "id": "cp_v1", "title": "Clip", "createdAt": "2026-01-01T00:00:00Z",
            "engine": "exec-studio@1", "root": "0:0", "pages": [], "media": []
        });
        if let Some(tl) = timeline {
            raw["timeline"] = tl;
        }
        serde_json::from_value(raw).unwrap()
    }

    #[test]
    fn canvas_open_rejects_projects_with_a_video_timeline() {
        assert!(ensure_canvas_surface(&parse_manifest(None)).is_ok());
        let err = ensure_canvas_surface(&parse_manifest(Some(json!({"tracks":[],"clips":[]}))))
            .unwrap_err();
        assert_eq!(err.code, "invalid_arguments");
        assert_eq!(err.message, "Open this video in Editor.");
    }
}
