use super::super::super::types::{DiffSide, PullRequestPageRequest};
use super::super::{
    client::Client,
    identity::{parse_remote, ProviderRepository},
};
use serde_json::{json, Value};

pub(super) fn repository() -> ProviderRepository {
    parse_remote("https://gitlab.com/team/subgroup/project.git", None).unwrap()
}
pub(super) fn head() -> String {
    "a".repeat(40)
}
pub(super) fn project() -> Value {
    json!({"id":42,"default_branch":"trunk","squash_option":"default_off","merge_method":"merge",
        "path_with_namespace":"team/subgroup/project","web_url":"https://gitlab.com/team/subgroup/project"})
}
pub(super) fn action_client(responses: Vec<Value>) -> Client {
    let mut all = vec![project()];
    all.extend(responses);
    Client::fixture(all)
}
pub(super) fn action_client_results(
    responses: Vec<Result<Value, crate::reliability::ServiceError>>,
) -> Client {
    let mut all = vec![Ok(project())];
    all.extend(responses);
    Client::fixture_results(all)
}
pub(super) fn mr() -> Value {
    json!({"id":70,"iid":7,"project_id":42,"source_project_id":42,"target_project_id":42,
        "source_branch":"feature/review","target_branch":"trunk","sha":head(),"state":"opened",
        "title":"Review changes","description":"Original body","draft":false,"reviewers":[],
        "web_url":"https://gitlab.com/team/subgroup/project/-/merge_requests/7",
        "diff_refs":{"base_sha":"b".repeat(40),"start_sha":"c".repeat(40),"head_sha":head()}})
}
pub(super) fn diff() -> Value {
    json!({"old_path":"src/old.ts","new_path":"src/new.ts","renamed_file":true,
    "diff":"@@ -3,3 +3,4 @@\n keep\n-old\n+new\n+extra\n tail\n"})
}

#[tokio::test]
async fn snapshot_reads_actual_gitlab_sources_and_exposes_only_supported_operations() {
    let client = Client::fixture(vec![
        project(),
        mr(),
        json!([
        {"id":1,"body":"/request_changes is plain user text","created_at":"2026-11-18T00:00:00Z","author":null,"type":null},
        {"id":2,"body":"system event","system":true}]),
        json!([{"id":"discussion1","individual_note":false,"notes":[{"id":3,"body":"Review this line","author":{"username":"reviewer"},"position":{"new_path":"src/new.ts","new_line":5,"head_sha":head()},"resolvable":true,"resolved":false}]}]),
        json!([diff()]),
        json!([{"id":88,"sha":"b".repeat(40),"status":"failed"},{"id":89,"sha":head(),"status":"success","ref":"feature/review","web_url":"https://gitlab.com/team/subgroup/project/-/pipelines/89"}]),
        json!({"approved":true,"approved_by":[{"user":{"id":4,"username":"reviewer"}}]}),
    ]);
    let value = super::snapshot(&client, &repository(), "feature/review", Some(7))
        .await
        .unwrap();
    assert_eq!(value["defaultBranch"], "trunk");
    assert_eq!(value["pullRequest"]["headRefOid"], head());
    assert_eq!(value["pullRequest"]["comments"][0]["author"], "ghost");
    assert_eq!(
        value["pullRequest"]["comments"].as_array().unwrap().len(),
        1
    );
    assert_eq!(
        value["pullRequest"]["threads"][0]["comments"][0]["databaseId"],
        3
    );
    assert_eq!(value["pullRequest"]["checks"].as_array().unwrap().len(), 1);
    assert_eq!(value["pullRequest"]["checks"][0]["conclusion"], "SUCCESS");
    assert_eq!(value["pullRequest"]["reviewDecision"], "APPROVED");
    assert_eq!(value["capabilities"]["requestChanges"], false);
    assert_eq!(value["capabilities"]["fileViewed"], false);
    assert!(client
        .requests()
        .iter()
        .all(|request| request.method == "GET"));
}

#[tokio::test]
async fn branch_discovery_does_not_select_another_forks_identical_branch_name() {
    let client = Client::fixture(vec![project(), json!([{"iid":8,"source_project_id":99}])]);
    let value = super::snapshot(&client, &repository(), "feature/review", None)
        .await
        .unwrap();
    assert!(value["pullRequest"].is_null());
    assert!(client.requests()[1]
        .endpoint
        .contains("source_branch=feature%2Freview"));
}

#[tokio::test]
async fn comment_filtering_preserves_the_raw_page_continuation() {
    let notes: Vec<_> = (0..100)
        .map(|id| json!({"id":id+1,"system":id!=99,"body":"Visible comment"}))
        .collect();
    let client = Client::fixture(vec![mr(), json!(notes)]);
    let request: PullRequestPageRequest =
        serde_json::from_value(json!({"number":7,"collection":"comments","cursor":"1"})).unwrap();
    let page = super::page(&client, &repository(), &request).await.unwrap();
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["pageInfo"]["hasNextPage"], true);
    assert_eq!(page["pageInfo"]["endCursor"], "2");
    assert!(super::support::cursor("https://evil.test/next").is_err());
    assert!(super::support::cursor("01").is_err());
}

#[test]
fn inline_positions_follow_renames_and_both_sides_of_context() {
    let added = super::position::position(&mr(), &diff(), &DiffSide::Right, 5).unwrap();
    assert_eq!(added["new_line"], 5);
    assert!(added.get("old_line").is_none());
    assert_eq!(added["old_path"], "src/old.ts");
    assert_eq!(added["new_path"], "src/new.ts");
    let context = super::position::position(&mr(), &diff(), &DiffSide::Right, 6).unwrap();
    assert_eq!(context["old_line"], 5);
    assert_eq!(context["new_line"], 6);
    let removed = super::position::position(&mr(), &diff(), &DiffSide::Left, 4).unwrap();
    assert_eq!(removed["old_line"], 4);
    assert!(removed.get("new_line").is_none());
    assert!(super::position::position(&mr(), &diff(), &DiffSide::Right, 100).is_err());
}

#[tokio::test]
async fn file_preview_pins_the_requested_remote_revision_before_and_after_loading() {
    let request = super::super::super::files::PullRequestFileRequest {
        number: 7,
        path: "src/new.ts".into(),
        head_oid: head(),
    };
    let client = Client::fixture(vec![mr(), json!([diff()]), mr()]);
    let patch = super::file_patch(&client, &repository(), &request)
        .await
        .unwrap();
    assert!(patch["patch"].as_str().unwrap().contains("+extra"));
    let mut changed = mr();
    changed["sha"] = json!("b".repeat(40));
    let client = Client::fixture(vec![mr(), json!([diff()]), changed]);
    assert_eq!(
        super::file_patch(&client, &repository(), &request)
            .await
            .unwrap_err()
            .code,
        "provider_head_changed"
    );
}
