use super::super::super::{advanced::PullRequestAdvancedAction, types::PullRequestAction};
use super::super::client::Client;
use super::tests::{action_client, head, mr, project, repository};
use serde_json::{json, Value};

fn advanced(value: Value) -> PullRequestAdvancedAction {
    serde_json::from_value(value).unwrap()
}

#[test]
fn file_statistics_count_source_lines_that_begin_with_diff_header_characters() {
    let file = super::normalize::file(
        &json!({"new_path":"src/code.ts","diff":"@@ -1 +1 @@\n---counter\n+++counter\n"}),
    );
    assert_eq!(file["additions"], 1);
    assert_eq!(file["deletions"], 1);
}

#[test]
fn draft_prefixes_are_idempotent_and_new_file_previews_use_dev_null() {
    assert_eq!(
        super::actions::draft_title("[Draft] New feature"),
        "[Draft] New feature"
    );
    let patch = super::files::patch(
        &json!({"old_path":"new.ts","new_path":"new.ts","new_file":true,"diff":"@@ -0,0 +1 @@\n+new"}),
    );
    assert!(patch["patch"].as_str().unwrap().contains("--- /dev/null"));
}

#[tokio::test]
async fn auto_merge_never_turns_into_immediate_merge_on_older_gitlab() {
    let client = Client::fixture(vec![
        mr(),
        project(),
        json!({"iid":7,"state":"opened","merge_when_pipeline_succeeds":true}),
    ]);
    let action = advanced(
        json!({"kind":"autoMerge","number":7,"headOid":head(),"method":"merge","enabled":true}),
    );
    super::advanced_action(&client, &repository(), &action)
        .await
        .unwrap();
    assert_eq!(
        client.requests()[2].body.as_ref().unwrap()["merge_when_pipeline_succeeds"],
        true
    );
}

#[tokio::test]
async fn unavailable_approvals_do_not_look_like_an_empty_review_history() {
    let limited = crate::reliability::ServiceError::new("provider_rate_limited", "Try later", true);
    let client = Client::fixture_results(vec![
        Ok(project()),
        Ok(mr()),
        Ok(json!([])),
        Ok(json!([])),
        Ok(json!([])),
        Ok(json!([])),
        Err(limited),
    ]);
    assert_eq!(
        super::snapshot(&client, &repository(), "feature/review", Some(7))
            .await
            .unwrap_err()
            .code,
        "provider_rate_limited"
    );
}

#[tokio::test]
async fn reviewer_update_preserves_reviewers_added_while_user_lookup_runs() {
    let mut original = mr();
    original["reviewers"] = json!([{"id":3,"username":"existing"}]);
    let mut concurrent = original.clone();
    concurrent["reviewers"] =
        json!([{"id":3,"username":"existing"},{"id":6,"username":"parallel"}]);
    let client = Client::fixture(vec![
        original,
        json!([{"id":9,"username":"new_reviewer"}]),
        concurrent,
        json!({"iid":7}),
    ]);
    let action =
        advanced(json!({"kind":"reviewers","number":7,"add":["new_reviewer"],"remove":[]}));
    super::advanced_action(&client, &repository(), &action)
        .await
        .unwrap();
    let requests = client.requests();
    assert_eq!(
        requests.last().unwrap().body.as_ref().unwrap()["reviewer_ids"],
        json!([3, 6, 9])
    );
}

#[tokio::test]
async fn draft_requests_and_system_notes_do_not_accept_unintended_mutations() {
    let mut draft = mr();
    draft["draft"] = json!(true);
    let client = action_client(vec![draft, json!({"state":"merged"})]);
    let merge: PullRequestAction = serde_json::from_value(
        json!({"kind":"merge","number":7,"method":"merge","headOid":head()}),
    )
    .unwrap();
    assert!(
        super::action(&client, &repository(), "feature/review", &merge)
            .await
            .is_err()
    );
    assert!(client
        .requests()
        .iter()
        .all(|request| request.method == "GET"));
    let client = Client::fixture(vec![mr(), json!({"id":9,"system":true}), json!({"id":900})]);
    let reaction = advanced(
        json!({"kind":"reaction","number":7,"commentId":9,"target":"issueComment","reaction":"+1"}),
    );
    assert!(super::advanced_action(&client, &repository(), &reaction)
        .await
        .is_err());
    assert!(client
        .requests()
        .iter()
        .all(|request| request.method == "GET"));
}
