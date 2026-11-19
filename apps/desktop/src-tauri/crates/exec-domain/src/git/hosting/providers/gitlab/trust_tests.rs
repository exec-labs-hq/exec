use super::super::super::types::PullRequestAction;
use super::super::client::Client;
use super::tests::{action_client_results, head, mr, project, repository};
use serde_json::{json, Value};

fn snapshot_responses(metadata: Value, request: Value, pipeline: Option<Value>) -> Vec<Value> {
    vec![
        metadata,
        request,
        json!([]),
        json!([]),
        json!([]),
        json!(pipeline.into_iter().collect::<Vec<_>>()),
        json!({"approved_by":[]}),
    ]
}

#[tokio::test]
async fn missing_published_branch_has_publish_guidance_instead_of_missing_pr_copy() {
    let missing =
        crate::reliability::ServiceError::new("provider_not_found", "Missing branch", false);
    let client = action_client_results(vec![Err(missing)]);
    let action:PullRequestAction=serde_json::from_value(json!({"kind":"create","title":"Request","body":"Body","base":"trunk","draft":false,"headOid":head()})).unwrap();
    assert_eq!(
        super::action(&client, &repository(), "unpublished", &action)
            .await
            .unwrap_err()
            .code,
        "provider_publish_required"
    );
    assert!(client
        .requests()
        .iter()
        .all(|request| request.method == "GET"));
}

#[tokio::test]
async fn project_metadata_must_match_the_registered_repository() {
    let mut metadata = project();
    metadata["path_with_namespace"] = json!("other/repository");
    let client = Client::fixture(vec![metadata, json!([])]);
    assert_eq!(
        super::snapshot(&client, &repository(), "feature/review", None)
            .await
            .unwrap_err()
            .code,
        "provider_repository_mismatch"
    );
}

#[tokio::test]
async fn remote_mr_links_must_use_the_expected_https_origin_and_project_path() {
    for url in [
        "https://evil.test/team/subgroup/project/-/merge_requests/7",
        "http://gitlab.com/team/subgroup/project/-/merge_requests/7",
        "https://gitlab.com/other/repository/-/merge_requests/7",
    ] {
        let mut current = mr();
        current["web_url"] = json!(url);
        let client = Client::fixture(snapshot_responses(project(), current, None));
        assert_eq!(
            super::snapshot(&client, &repository(), "feature/review", Some(7))
                .await
                .unwrap_err()
                .code,
            "provider_repository_mismatch"
        );
    }
}

#[tokio::test]
async fn pipeline_links_cannot_escape_the_expected_server_or_target_project() {
    for url in [
        "https://evil.test/team/subgroup/project/-/pipelines/88",
        "https://gitlab.com/other/repository/-/pipelines/88",
    ] {
        let pipeline = json!({"id":88,"project_id":42,"sha":head(),"status":"success","ref":"feature/review","web_url":url});
        let client = Client::fixture(snapshot_responses(project(), mr(), Some(pipeline)));
        assert_eq!(
            super::snapshot(&client, &repository(), "feature/review", Some(7))
                .await
                .unwrap_err()
                .code,
            "provider_repository_mismatch"
        );
    }
}

#[tokio::test]
async fn explicitly_selected_fork_mrs_keep_their_target_repository_and_source_pipeline() {
    let mut current = mr();
    current["source_project_id"] = json!(99);
    let pipeline = json!({"id":88,"project_id":99,"sha":head(),"status":"success","ref":"feature/review","web_url":"https://gitlab.com/contributor/fork/-/pipelines/88"});
    let client = Client::fixture(snapshot_responses(project(), current, Some(pipeline)));
    let value = super::snapshot(&client, &repository(), "local-other-branch", Some(7))
        .await
        .unwrap();
    assert_eq!(value["pullRequest"]["number"], 7);
    assert_eq!(
        value["pullRequest"]["checks"][0]["detailsUrl"],
        "https://gitlab.com/contributor/fork/-/pipelines/88"
    );
}

#[tokio::test]
async fn oversized_job_traces_keep_recent_failure_lines_and_report_truncation() {
    let trace = format!(
        "{}recent-failure-marker\n",
        "x".repeat(8 * 1024 * 1024 + 4096)
    );
    let client = Client::fixture(vec![
        mr(),
        json!([{"id":88,"sha":head()}]),
        json!([{"id":9,"name":"lint"}]),
        json!(trace),
    ]);
    let request = super::super::super::checks::PullRequestCheckLogRequest {
        number: 7,
        run_id: 88,
    };
    let output = super::check_log(&client, &repository(), &request)
        .await
        .unwrap();
    assert_eq!(output["truncated"], true);
    assert!(output["text"]
        .as_str()
        .unwrap()
        .contains("recent-failure-marker"));
}

#[tokio::test]
async fn core_mutations_validate_project_identity_before_loading_or_mutating_the_mr() {
    let mut metadata = project();
    metadata["path_with_namespace"] = json!("another/project");
    let client = Client::fixture(vec![metadata]);
    let action: PullRequestAction =
        serde_json::from_value(json!({"kind":"comment","number":7,"body":"Comment"})).unwrap();
    assert_eq!(
        super::action(&client, &repository(), "feature/review", &action)
            .await
            .unwrap_err()
            .code,
        "provider_repository_mismatch"
    );
    assert_eq!(client.requests().len(), 1);
    for code in [
        "provider_not_found",
        "provider_permission",
        "provider_auth_required",
    ] {
        let error = crate::reliability::ServiceError::new(code, "Preserved failure", false);
        let client = action_client_results(vec![Err(error)]);
        assert_eq!(
            super::action(&client, &repository(), "feature/review", &action)
                .await
                .unwrap_err()
                .code,
            code
        );
    }
}
