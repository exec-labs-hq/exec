use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tauri::State;

use super::admission;
use crate::studio::authority_observation::AuthorityPass;
use crate::studio::{authority, project_access, state::StudioState};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_open(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    slug: String,
    client_id: String,
    state_vector: Option<String>,
    draft: Option<bool>,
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
        let opened = project_access::open_checked(
            &state,
            &grant,
            project_access::OpenTarget {
                root: crate::studio::files::Root::from_draft_flag(draft),
                slug: &slug,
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
        eprintln!(
            "[canvas-open] failed code={} retryable={} elapsed_ms={}",
            error.code,
            error.retryable,
            started.elapsed().as_millis()
        );
    })
}
