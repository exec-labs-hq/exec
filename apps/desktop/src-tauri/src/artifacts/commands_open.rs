//! Opening one authorized artifact and minting the capability to show it in a page.
use exec_domain::reliability::ServiceError;
use serde::Serialize;

use super::{run_read, Shared};
use crate::artifacts::files::Root;
use crate::artifacts::model::ArtifactOpenSnapshot;
use crate::artifacts::operations::open_artifact;
use crate::artifacts::page::session::PageSession;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenResponse {
    #[serde(flatten)]
    snapshot: ArtifactOpenSnapshot,
    /// Lets `artifact_page_open` show this view; `None` while the artifact has no HTML.
    page_token: Option<String>,
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_open(
    state: Shared<'_>,
    thread_id: String,
    slug: String,
    artifact_id: Option<String>,
    draft: Option<bool>,
    version_id: Option<String>,
) -> Result<OpenResponse, ServiceError> {
    let started = std::time::Instant::now();
    let result = async {
        let root = Root::from_draft_flag(draft);
        let (grant, snapshot) = run_read(&state, &thread_id, move |grant| {
            let snapshot = open_artifact(
                &grant,
                root,
                &slug,
                artifact_id.as_deref(),
                version_id.as_deref(),
            )?;
            Ok((grant, snapshot))
        })
        .await?;
        let Some(entry) = snapshot.entry.clone() else {
            return Ok(OpenResponse {
                snapshot,
                page_token: None,
            });
        };
        let token = state.pages.sessions.register(PageSession::new(
            &grant,
            root,
            &snapshot.artifact_id,
            &snapshot.slug,
            snapshot.served_version_id.as_deref(),
            &entry,
        ));
        Ok(OpenResponse {
            snapshot,
            page_token: Some(token),
        })
    }
    .await;
    result.inspect_err(|error: &ServiceError| {
        tracing::warn!(
            target: "artifact-open",
            code = %error.code,
            retryable = error.retryable,
            elapsed_ms = started.elapsed().as_millis() as u64,
            "artifact open failed"
        );
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::artifacts::operations::create_artifact;
    use crate::artifacts::test_support::grant;

    /// `ui/platform/tauri/artifacts.ts` is written by hand, so the wire keys it reads are pinned here.
    #[test]
    fn open_response_wire_keys_match_the_typescript_contract() {
        let (_, grant) = grant("wire");
        let created = create_artifact(&grant, Root::Saved, "Wire").unwrap();
        let snapshot = open_artifact(&grant, Root::Saved, &created.slug, None, None).unwrap();
        let response = OpenResponse {
            snapshot,
            page_token: Some("t".into()),
        };
        let wire = serde_json::to_value(&response).unwrap();
        let mut keys: Vec<&str> = wire
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            [
                "activeVersionId",
                "artifactId",
                "currentVersion",
                "draft",
                "entry",
                "files",
                "folder",
                "pageToken",
                "servedVersionId",
                "slug",
                "title",
                "updatedAt",
                "versions",
            ]
        );
        let reference = serde_json::to_value(&created).unwrap();
        let mut ref_keys: Vec<&str> = reference
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        ref_keys.sort_unstable();
        assert_eq!(
            ref_keys,
            [
                "artifactId",
                "draft",
                "folder",
                "slug",
                "title",
                "updatedAt"
            ]
        );
    }
}
