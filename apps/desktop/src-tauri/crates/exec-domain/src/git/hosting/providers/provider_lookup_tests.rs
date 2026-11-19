use super::client::Client;
use super::{azure, bitbucket};
use serde_json::json;
#[path = "provider_lookup_fixtures.rs"]
pub(super) mod fixtures;
use fixtures::{metadata, pull_request, repository, OID};

#[test]
fn lookup_builders_encode_branches_and_preserve_draft_creation() {
    let endpoint =
        bitbucket::lookup_endpoint("team/repo", "feature/quoted\"&state=MERGED").unwrap();
    let parsed = url::Url::parse(&format!("https://example.test/{endpoint}")).unwrap();
    let params = parsed
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(params["state"], "OPEN");
    assert!(params["q"].contains("source.repository.full_name=\"team/repo\""));
    assert!(params["q"].contains("quoted\\\"&state=MERGED"));
    let endpoint = azure::lookup_endpoint("feature/one&searchCriteria.status=completed").unwrap();
    let parsed = url::Url::parse(&format!("https://example.test/{endpoint}")).unwrap();
    let params = parsed
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(params["searchCriteria.status"], "active");
    assert_eq!(
        params["searchCriteria.sourceRefName"],
        "refs/heads/feature/one&searchCriteria.status=completed"
    );
    assert_eq!(
        bitbucket::create_body("Title", "Body", "main", true, "feature/review").unwrap()["draft"],
        true
    );
    assert_eq!(
        azure::create_body("Title", "Body", "main", true, "feature/review").unwrap()["isDraft"],
        true
    );
    assert!(bitbucket::create_body("", "", "main", false, "main").is_err());
    assert!(azure::create_body("Title", "", "main", false, "@{-1}").is_err());
    assert!(bitbucket::lookup_endpoint("team/repo", "bad\0branch").is_err());
}

#[test]
fn lookup_normalizers_enforce_repository_identity_and_real_states() {
    for (provider, states) in [
        (false, ["OPEN", "MERGED", "DECLINED"]),
        (true, ["active", "completed", "abandoned"]),
    ] {
        for (raw_state, expected) in states.into_iter().zip(["OPEN", "MERGED", "CLOSED"]) {
            let mut raw = pull_request(provider);
            raw[if provider { "status" } else { "state" }] = json!(raw_state);
            let normalized = if provider {
                azure::normalize(&raw, &repository(true))
            } else {
                bitbucket::normalize(&raw, &repository(false))
            }
            .unwrap();
            assert_eq!(normalized["state"], expected);
            assert_eq!(normalized["number"], 7);
            assert_eq!(normalized["headRefOid"], OID);
            assert_eq!(normalized["isDraft"], true);
            assert!(normalized["comments"].as_array().unwrap().is_empty());
        }
    }
    let mut raw = pull_request(false);
    raw["destination"]["repository"]["full_name"] = json!("other/repo");
    assert!(bitbucket::normalize(&raw, &repository(false)).is_err());
    let mut raw = pull_request(true);
    raw["repository"]["project"]["name"] = json!("Other project");
    assert!(azure::normalize(&raw, &repository(true)).is_err());
    let mut raw = pull_request(false);
    raw["source"]["commit"]["hash"] = json!("short");
    assert!(bitbucket::normalize(&raw, &repository(false)).is_err());
}

#[tokio::test]
async fn bitbucket_lookup_loads_real_status_pages_and_rechecks_head() {
    let raw = pull_request(false);
    let client = Client::fixture(vec![
        metadata(false),
        json!({"values":[raw.clone()]}),
        raw.clone(),
        json!({"values":[{"key":"build","name":"Build","state":"SUCCESSFUL","url":"https://ci.example.test/1"}],"next":"https://api.bitbucket.org/2.0/repositories/team/repo/commit/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/statuses?page=2"}),
        json!({"values":[{"key":"test","name":"Tests","state":"FAILED","url":"javascript:alert(1)"}]}),
        raw,
    ]);
    let snapshot = bitbucket::snapshot(&client, &repository(false), "feature/review", None)
        .await
        .unwrap();
    assert_eq!(snapshot["defaultBranch"], "main");
    assert_eq!(snapshot["capabilities"]["checks"], true);
    assert_eq!(
        snapshot["pullRequest"]["checks"][0]["conclusion"],
        "success"
    );
    assert_eq!(
        snapshot["pullRequest"]["checks"][1]["conclusion"],
        "failure"
    );
    assert_eq!(snapshot["pullRequest"]["checks"][1]["detailsUrl"], "");
    assert_eq!(client.requests().len(), 6);
    assert_eq!(
        client.requests()[4].endpoint,
        "commit/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/statuses?page=2"
    );
}

#[tokio::test]
async fn bitbucket_check_pagination_never_leaves_repository_or_loops_forever() {
    let raw = pull_request(false);
    let client = Client::fixture(vec![
        metadata(false),
        raw.clone(),
        json!({"values":[],"next":"https://attacker.example/collect"}),
    ]);
    assert!(
        bitbucket::snapshot(&client, &repository(false), "feature/review", Some(7))
            .await
            .is_err()
    );
    assert_eq!(client.requests().len(), 3);
    let page = json!({"values":[],"next":"https://api.bitbucket.org/2.0/repositories/team/repo/commit/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/statuses?page=1"});
    let mut pages = vec![metadata(false), raw];
    pages.extend(std::iter::repeat_n(page, 20));
    let client = Client::fixture(pages);
    assert_eq!(
        bitbucket::snapshot(&client, &repository(false), "feature/review", Some(7))
            .await
            .unwrap_err()
            .code,
        "provider_page_limit"
    );
    assert_eq!(client.requests().len(), 22);
}

#[tokio::test]
async fn azure_lookup_loads_full_description_and_only_current_iteration_statuses() {
    let mut raw = pull_request(true);
    raw["description"] = json!("full description ".repeat(100));
    let client = Client::fixture(vec![
        metadata(true),
        json!({"value":[{"pullRequestId":7,"sourceRefName":"refs/heads/feature/review","description":"truncated"}]}),
        raw.clone(),
        json!({"value":[{"id":1,"sourceRefCommit":{"commitId":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}},{"id":2,"sourceRefCommit":{"commitId":OID}}]}),
        json!({"value":[{"id":1,"iterationId":1,"state":"succeeded","context":{"name":"Old build"}},{"id":2,"iterationId":2,"state":"failed","context":{"name":"Current build"},"targetUrl":"https://ci.example.test/2"}]}),
        raw.clone(),
    ]);
    let snapshot = azure::snapshot(&client, &repository(true), "feature/review", None)
        .await
        .unwrap();
    assert_eq!(snapshot["pullRequest"]["body"], raw["description"]);
    assert_eq!(snapshot["pullRequest"]["mergeable"], "CONFLICTING");
    assert_eq!(
        snapshot["pullRequest"]["checks"].as_array().unwrap().len(),
        1
    );
    assert_eq!(
        snapshot["pullRequest"]["checks"][0]["name"],
        "Current build"
    );
    assert_eq!(
        snapshot["pullRequest"]["checks"][0]["conclusion"],
        "failure"
    );
    assert!(client.requests()[1]
        .endpoint
        .contains("searchCriteria.sourceRepositoryId="));
    assert_eq!(
        client.requests()[2].endpoint,
        "pullrequests/7?api-version=7.1"
    );
}

#[tokio::test]
async fn provider_lookup_empty_results_stay_empty_and_head_races_fail() {
    let client = Client::fixture(vec![metadata(false), json!({"values":[]})]);
    assert!(
        bitbucket::snapshot(&client, &repository(false), "feature/review", None)
            .await
            .unwrap()["pullRequest"]
            .is_null()
    );
    assert_eq!(client.requests().len(), 2);
    let client = Client::fixture(vec![metadata(true), json!({"value":[]})]);
    assert!(
        azure::snapshot(&client, &repository(true), "feature/review", None)
            .await
            .unwrap()["pullRequest"]
            .is_null()
    );
    assert_eq!(client.requests().len(), 2);
    let raw = pull_request(false);
    let mut changed = raw.clone();
    changed["source"]["commit"]["hash"] = json!("b".repeat(40));
    let client = Client::fixture(vec![metadata(false), raw, json!({"values":[]}), changed]);
    assert_eq!(
        bitbucket::snapshot(&client, &repository(false), "feature/review", Some(7))
            .await
            .unwrap_err()
            .code,
        "review_changed"
    );
}
