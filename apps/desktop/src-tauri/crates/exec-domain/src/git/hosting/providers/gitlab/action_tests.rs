use super::super::super::{advanced::PullRequestAdvancedAction, types::PullRequestAction};
use super::super::client::Client;
use super::tests::{action_client, action_client_results, diff, head, mr, repository};
use serde_json::{json, Value};

fn request(value: Value) -> PullRequestAction {
    serde_json::from_value(value).unwrap()
}
fn advanced(value: Value) -> PullRequestAdvancedAction {
    serde_json::from_value(value).unwrap()
}

#[tokio::test]
async fn comments_and_replies_use_the_mr_scoped_gitlab_resources() {
    let client = action_client(vec![mr(), json!({"id":101})]);
    super::action(
        &client,
        &repository(),
        "feature/review",
        &request(json!({"kind":"comment","number":7,"body":"Please clarify."})),
    )
    .await
    .unwrap();
    assert_eq!(client.requests()[2].endpoint, "merge_requests/7/notes");
    assert_eq!(
        client.requests()[2].body.as_ref().unwrap()["body"],
        "Please clarify."
    );
    let unrelated: Vec<_> = (0..100)
        .map(|id| json!({"id":format!("discussion{id}"),"notes":[{"id":id+1}]}))
        .collect();
    let client = action_client(vec![
        mr(),
        json!(unrelated),
        json!([{"id":"correct-thread","notes":[{"id":9999,"body":"Target"}]}]),
        json!({"id":10000}),
    ]);
    super::action(
        &client,
        &repository(),
        "feature/review",
        &request(json!({"kind":"reply","number":7,"commentId":9999,"body":"Reply"})),
    )
    .await
    .unwrap();
    assert_eq!(
        client.requests()[3].endpoint,
        "merge_requests/7/discussions?per_page=100&page=2"
    );
    assert_eq!(
        client.requests()[4].endpoint,
        "merge_requests/7/discussions/correct-thread/notes"
    );
}

#[tokio::test]
async fn inline_comment_sends_all_three_shas_and_the_selected_diff_position() {
    let client = action_client(vec![mr(), json!([diff()]), mr(), json!({"id":"posted"})]);
    let action = request(
        json!({"kind":"inlineComment","number":7,"path":"src/new.ts","line":5,"side":"RIGHT","body":"Clarify this addition.","commitOid":head()}),
    );
    super::action(&client, &repository(), "feature/review", &action)
        .await
        .unwrap();
    let calls = client.requests();
    let body = calls[4].body.as_ref().unwrap();
    assert_eq!(calls[4].endpoint, "merge_requests/7/discussions");
    assert_eq!(body["position"]["head_sha"], head());
    assert_eq!(body["position"]["base_sha"], "b".repeat(40));
    assert_eq!(body["position"]["start_sha"], "c".repeat(40));
    assert_eq!(body["position"]["new_line"], 5);
    assert_eq!(body["position"]["old_path"], "src/old.ts");
}

#[tokio::test]
async fn stale_approval_and_unpublished_creation_never_send_a_write() {
    let mut changed = mr();
    changed["sha"] = json!("b".repeat(40));
    let client = action_client(vec![changed]);
    let action =
        request(json!({"kind":"review","number":7,"event":"APPROVE","body":"","headOid":head()}));
    assert_eq!(
        super::action(&client, &repository(), "feature/review", &action)
            .await
            .unwrap_err()
            .code,
        "provider_head_changed"
    );
    assert!(client.requests().iter().all(|call| call.method == "GET"));
    let client = action_client(vec![json!({"commit":{"id":"b".repeat(40)}})]);
    let action = request(
        json!({"kind":"create","title":"New request","body":"Body","base":"trunk","draft":true,"headOid":head()}),
    );
    assert_eq!(
        super::action(&client, &repository(), "feature/review", &action)
            .await
            .unwrap_err()
            .code,
        "provider_publish_required"
    );
    assert_eq!(client.requests().len(), 2);
}

#[tokio::test]
async fn approvals_are_sha_pinned_and_partial_comment_outcomes_are_explicit() {
    let denied = crate::reliability::ServiceError::new("provider_permission", "No access", false);
    let client = action_client_results(vec![Ok(mr()), Ok(json!({"approved":true})), Err(denied)]);
    let action = request(
        json!({"kind":"review","number":7,"event":"APPROVE","body":"Looks good.","headOid":head()}),
    );
    assert_eq!(
        super::action(&client, &repository(), "feature/review", &action)
            .await
            .unwrap_err()
            .code,
        "provider_partial_success"
    );
    let calls = client.requests();
    assert_eq!(calls[2].endpoint, "merge_requests/7/approve");
    assert_eq!(calls[2].body.as_ref().unwrap()["sha"], head());
    assert_eq!(calls[3].endpoint, "merge_requests/7/notes");
}

#[tokio::test]
async fn edits_check_the_original_metadata_and_merge_strategy_is_not_faked() {
    let client = action_client(vec![mr()]);
    let action = request(
        json!({"kind":"edit","number":7,"title":"Edited title","body":"Edited body","expectedTitle":"Stale title","expectedBody":"Original body"}),
    );
    assert_eq!(
        super::action(&client, &repository(), "feature/review", &action)
            .await
            .unwrap_err()
            .code,
        "provider_pr_changed"
    );
    assert_eq!(client.requests().len(), 2);
    let client = Client::fixture(vec![]);
    let action = request(
        json!({"kind":"review","number":7,"event":"REQUEST_CHANGES","body":"Changes needed","headOid":head()}),
    );
    assert_eq!(
        super::action(&client, &repository(), "feature/review", &action)
            .await
            .unwrap_err()
            .code,
        "provider_unsupported_action"
    );
    let action = request(json!({"kind":"merge","number":7,"method":"rebase","headOid":head()}));
    assert_eq!(
        super::action(&client, &repository(), "feature/review", &action)
            .await
            .unwrap_err()
            .code,
        "provider_unsupported_action"
    );
    assert!(client.requests().is_empty());
}

#[tokio::test]
async fn merge_and_thread_resolution_send_native_gitlab_contracts() {
    let client = action_client(vec![mr(), json!({"iid":7,"state":"merged"})]);
    let action = request(json!({"kind":"merge","number":7,"method":"squash","headOid":head()}));
    super::action(&client, &repository(), "feature/review", &action)
        .await
        .unwrap();
    assert_eq!(
        client.requests()[2].body.as_ref().unwrap(),
        &json!({"sha":head(),"squash":true,"auto_merge":false})
    );
    let client = action_client(vec![
        mr(),
        json!({"id":"thread1","notes":[{"resolvable":true}]}),
        json!({"id":"thread1"}),
    ]);
    let action =
        request(json!({"kind":"resolveThread","number":7,"threadId":"thread1","resolved":true}));
    super::action(&client, &repository(), "feature/review", &action)
        .await
        .unwrap();
    assert_eq!(client.requests()[3].method, "PUT");
    assert_eq!(
        client.requests()[3].body.as_ref().unwrap()["resolved"],
        true
    );
}

#[tokio::test]
async fn reviewer_changes_preserve_other_reviewers_and_foreign_pipelines_cannot_run() {
    let mut current = mr();
    current["reviewers"] = json!([{"id":3,"username":"existing"}]);
    let client = Client::fixture(vec![
        current.clone(),
        json!([{"id":9,"username":"new_reviewer"}]),
        current,
        json!({"iid":7}),
    ]);
    let action =
        advanced(json!({"kind":"reviewers","number":7,"add":["new_reviewer"],"remove":[]}));
    super::advanced_action(&client, &repository(), &action)
        .await
        .unwrap();
    assert_eq!(
        client.requests()[3].body.as_ref().unwrap()["reviewer_ids"],
        json!([3, 9])
    );
    let client = Client::fixture(vec![mr(), json!([{"id":88,"sha":"b".repeat(40)}])]);
    let action = advanced(json!({"kind":"rerunChecks","number":7,"runId":88,"failedOnly":true}));
    assert_eq!(
        super::advanced_action(&client, &repository(), &action)
            .await
            .unwrap_err()
            .code,
        "provider_head_changed"
    );
    assert!(client.requests().iter().all(|call| call.method == "GET"));
}

#[tokio::test]
async fn ready_reactions_retries_and_logs_use_their_real_provider_contracts() {
    let mut draft = mr();
    draft["title"] = json!("Draft: [WIP] Review changes");
    draft["draft"] = json!(true);
    let client = action_client(vec![draft, mr()]);
    super::action(
        &client,
        &repository(),
        "feature/review",
        &request(json!({"kind":"ready","number":7})),
    )
    .await
    .unwrap();
    assert_eq!(
        client.requests()[2].body.as_ref().unwrap()["title"],
        "Review changes"
    );
    let client = Client::fixture(vec![
        mr(),
        json!({"id":3,"system":false,"type":"DiscussionNote"}),
        json!({"id":333}),
    ]);
    let reaction = advanced(
        json!({"kind":"reaction","number":7,"commentId":3,"target":"reviewComment","reaction":"+1"}),
    );
    super::advanced_action(&client, &repository(), &reaction)
        .await
        .unwrap();
    assert_eq!(
        client.requests()[2].endpoint,
        "merge_requests/7/notes/3/award_emoji"
    );
    assert_eq!(
        client.requests()[2].body.as_ref().unwrap()["name"],
        "thumbsup"
    );
    let client = Client::fixture(vec![
        mr(),
        json!([{"id":88,"sha":head()}]),
        json!({"id":88,"status":"pending"}),
    ]);
    let retry = advanced(json!({"kind":"rerunChecks","number":7,"runId":88,"failedOnly":true}));
    super::advanced_action(&client, &repository(), &retry)
        .await
        .unwrap();
    assert_eq!(client.requests()[2].endpoint, "pipelines/88/retry");
    let client = Client::fixture(vec![
        mr(),
        json!([{"id":88,"sha":head()}]),
        json!([{"id":9,"name":"lint"}]),
        json!("\u{1b}[31mLint failed\u{1b}[0m\n"),
    ]);
    let log = super::super::super::checks::PullRequestCheckLogRequest {
        number: 7,
        run_id: 88,
    };
    let output = super::check_log(&client, &repository(), &log)
        .await
        .unwrap();
    assert!(output["text"].as_str().unwrap().contains("Lint failed"));
    assert!(!output["text"].as_str().unwrap().contains('\u{1b}'));
    assert_eq!(client.requests()[3].endpoint, "jobs/9/trace");
}
