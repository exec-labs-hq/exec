use serde_json::{json, Value};

use super::super::types::PullRequestAction;
use super::client::Client;
use super::gitea::{create, create_body, lookup_endpoint, normalize, snapshot, validate_published};
use super::identity::{parse_remote, ProviderRepository};

fn repository() -> ProviderRepository {
    parse_remote("https://gitea.com/acme/project.git", None).unwrap()
}
fn metadata() -> Value {
    json!({"full_name":"acme/project","default_branch":"trunk"})
}
fn pull(number: u64, branch: &str) -> Value {
    json!({"number":number,"title":"Improve navigation","body":"Preserve keyboard focus.",
        "html_url":"javascript:invalid()","state":"open","merged":false,"mergeable":true,
        "head":{"ref":branch,"sha":"a".repeat(40),"repo":{"full_name":"acme/project"}},
        "base":{"ref":"trunk","sha":"b".repeat(40),"repo":{"full_name":"acme/project"}}})
}
fn action(draft: bool) -> PullRequestAction {
    PullRequestAction::Create {
        title: "Improve navigation".into(),
        body: "Preserve keyboard focus.".into(),
        base: "trunk".into(),
        draft,
        head_oid: "a".repeat(40),
    }
}

#[test]
fn gitea_request_builders_follow_documented_v1_contract() {
    let endpoint = lookup_endpoint(2);
    let parsed = url::Url::parse(&format!("https://example.invalid/{endpoint}")).unwrap();
    let params = parsed
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(parsed.path(), "/pulls");
    assert_eq!(params.get("state").unwrap(), "open");
    assert_eq!(params.get("page").unwrap(), "2");
    assert_eq!(params.get("limit").unwrap(), "50");
    assert_eq!(
        create_body(
            "Improve navigation",
            "Details",
            "trunk",
            false,
            "feature/ui"
        )
        .unwrap(),
        json!({"title":"Improve navigation","body":"Details","base":"trunk","head":"feature/ui"})
    );
    assert_eq!(
        create_body("Title", "", "trunk", true, "feature/ui")
            .unwrap_err()
            .code,
        "provider_unsupported_action"
    );
    assert!(create_body("Title", "", "same", false, "same").is_err());
    assert!(create_body("Title", "", "-unsafe", false, "feature/ui").is_err());
}

#[test]
fn gitea_metadata_validates_identity_and_derives_safe_canonical_url() {
    let repo = repository();
    let normalized = normalize(&pull(7, "feature/ui"), &repo).unwrap();
    assert_eq!(normalized["url"], "https://gitea.com/acme/project/pulls/7");
    assert_eq!(normalized["headRefOid"], "a".repeat(40));
    assert_eq!(normalized["state"], "OPEN");
    let mut merged = pull(7, "feature/ui");
    merged["merged"] = json!(true);
    assert_eq!(normalize(&merged, &repo).unwrap()["state"], "MERGED");
    let mut foreign = pull(7, "feature/ui");
    foreign["base"]["repo"]["full_name"] = json!("other/project");
    assert!(normalize(&foreign, &repo).is_err());
}

#[tokio::test]
async fn gitea_lookup_exhausts_pages_and_does_not_match_an_unrelated_fork() {
    let repo = repository();
    let mut foreign = pull(3, "feature/ui");
    foreign["head"]["repo"]["full_name"] = json!("outsider/project");
    let client = Client::fixture(vec![
        metadata(),
        json!([foreign]),
        json!([pull(7, "feature/ui")]),
        json!([]),
        pull(7, "feature/ui"),
    ]);
    let result = snapshot(&client, &repo, None, "feature/ui").await.unwrap();
    assert_eq!(result["pullRequest"]["number"], 7);
    assert_eq!(result["defaultBranch"], "trunk");
    assert_eq!(result["provider"], "gitea");
    assert_eq!(result["capabilities"]["comments"], false);
    assert_eq!(result["capabilities"]["draft"], false);
    assert!(!result["repositoryKey"].as_str().unwrap().is_empty());
    let endpoints = client
        .requests()
        .into_iter()
        .map(|r| r.endpoint)
        .collect::<Vec<_>>();
    assert_eq!(
        endpoints,
        vec![
            "".to_owned(),
            lookup_endpoint(1),
            lookup_endpoint(2),
            lookup_endpoint(3),
            "pulls/7".to_owned()
        ]
    );
}

#[tokio::test]
async fn gitea_explicit_lookup_does_not_depend_on_the_current_branch() {
    let client = Client::fixture(vec![metadata(), pull(7, "some-other-branch")]);
    let result = snapshot(&client, &repository(), Some(7), "").await.unwrap();
    assert_eq!(result["pullRequest"]["headRefName"], "some-other-branch");
    assert_eq!(client.requests().len(), 2);
}

#[tokio::test]
async fn gitea_ambiguous_or_bounded_lookup_never_claims_no_pull_request() {
    let client = Client::fixture(vec![
        metadata(),
        json!([pull(7, "feature/ui"), pull(8, "feature/ui")]),
    ]);
    assert_eq!(
        snapshot(&client, &repository(), None, "feature/ui")
            .await
            .unwrap_err()
            .code,
        "review_ambiguous"
    );
    let mut pages = vec![metadata()];
    pages.extend((0..20).map(|_| json!([pull(1, "another-branch")])));
    let client = Client::fixture(pages);
    assert_eq!(
        snapshot(&client, &repository(), None, "feature/ui")
            .await
            .unwrap_err()
            .code,
        "provider_page_limit"
    );
}

#[tokio::test]
async fn gitea_creation_verifies_published_head_and_sends_exactly_one_post() {
    let client = Client::fixture(vec![
        metadata(),
        json!([]),
        json!({"name":"feature/ui","commit":{"id":"a".repeat(40)}}),
        pull(9, "feature/ui"),
    ]);
    let result = create(&client, &repository(), &action(false), "feature/ui")
        .await
        .unwrap();
    assert_eq!(result["number"], 9);
    let requests = client.requests();
    assert_eq!(requests.len(), 4);
    assert_eq!(requests[2].endpoint, "branches/feature%2Fui");
    assert_eq!(requests[3].method, "POST");
    assert_eq!(requests[3].endpoint, "pulls");
    assert_eq!(
        requests[3].body,
        Some(
            json!({"title":"Improve navigation","body":"Preserve keyboard focus.","head":"feature/ui","base":"trunk"})
        )
    );
}

#[tokio::test]
async fn gitea_unpublished_head_and_unsupported_draft_never_post() {
    let client = Client::fixture(vec![
        metadata(),
        json!([]),
        json!({"name":"feature/ui","commit":{"id":"b".repeat(40)}}),
    ]);
    assert_eq!(
        create(&client, &repository(), &action(false), "feature/ui")
            .await
            .unwrap_err()
            .code,
        "publish_required"
    );
    assert!(client
        .requests()
        .iter()
        .all(|request| request.method == "GET"));
    let client = Client::fixture(vec![]);
    assert_eq!(
        create(&client, &repository(), &action(true), "feature/ui")
            .await
            .unwrap_err()
            .code,
        "provider_unsupported_action"
    );
    assert!(client.requests().is_empty());
    assert!(validate_published(
        &json!({"name":"different","commit":{"id":"a".repeat(40)}}),
        "feature/ui",
        &"a".repeat(40)
    )
    .is_err());
}

#[tokio::test]
async fn gitea_malformed_post_response_reports_uncertainty_without_retrying() {
    let client = Client::fixture(vec![
        metadata(),
        json!([]),
        json!({"name":"feature/ui","commit":{"id":"a".repeat(40)}}),
        json!({}),
    ]);
    assert_eq!(
        create(&client, &repository(), &action(false), "feature/ui")
            .await
            .unwrap_err()
            .code,
        "creation_unconfirmed"
    );
    assert_eq!(
        client
            .requests()
            .iter()
            .filter(|request| request.method == "POST")
            .count(),
        1
    );
}

#[tokio::test]
async fn gitea_missing_published_branch_reports_publish_guidance_only_for_its_404() {
    use super::client::status_error;
    use crate::reliability::ServiceError;
    for (failure_at, error, expected) in [
        (2, status_error(404), "publish_required"),
        (0, status_error(404), "provider_not_found"),
        (1, status_error(404), "provider_not_found"),
        (2, status_error(401), "provider_auth_required"),
        (2, status_error(403), "provider_permission"),
        (
            2,
            ServiceError::new("provider_response_invalid", "Malformed fixture", true),
            "provider_response_invalid",
        ),
    ] {
        let mut responses = vec![Ok(metadata()), Ok(json!([]))];
        responses.truncate(failure_at);
        responses.push(Err(error));
        let client = Client::fixture_results(responses);
        let error = create(&client, &repository(), &action(false), "feature/ui")
            .await
            .unwrap_err();
        assert_eq!(error.code, expected, "failure at request {failure_at}");
        if expected == "publish_required" {
            assert!(error.message.contains("Publish"));
        }
        assert!(client
            .requests()
            .iter()
            .all(|request| request.method == "GET"));
    }
}
