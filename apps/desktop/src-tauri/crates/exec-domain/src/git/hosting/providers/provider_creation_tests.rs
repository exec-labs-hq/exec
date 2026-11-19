use super::client::Client;
use super::provider_lookup_tests::fixtures::{metadata, published, pull_request, repository, OID};
use super::{azure, bitbucket};
use crate::reliability::ServiceError;
use serde_json::json;

#[tokio::test]
async fn bitbucket_creation_verifies_published_commit_before_single_post() {
    let client = Client::fixture(vec![
        metadata(false),
        json!({"values":[]}),
        published(false),
        pull_request(false),
    ]);
    let created = bitbucket::create(
        &client,
        &repository(false),
        "Review change",
        "Body",
        "main",
        true,
        "feature/review",
        OID,
    )
    .await
    .unwrap();
    assert_eq!(created["number"], 7);
    let requests = client.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|request| request.method == "POST")
            .count(),
        1
    );
    assert_eq!(requests[2].endpoint, "refs/branches/feature%2Freview");
    assert_eq!(
        requests[3].body.as_ref().unwrap()["source"]["branch"]["name"],
        "feature/review"
    );
    let mut stale = published(false);
    stale["target"]["hash"] = json!("b".repeat(40));
    let client = Client::fixture(vec![metadata(false), json!({"values":[]}), stale]);
    assert_eq!(
        bitbucket::create(
            &client,
            &repository(false),
            "Title",
            "Body",
            "main",
            false,
            "feature/review",
            OID
        )
        .await
        .unwrap_err()
        .code,
        "publish_required"
    );
    assert!(client
        .requests()
        .iter()
        .all(|request| request.method == "GET"));
}

#[tokio::test]
async fn azure_creation_uses_exact_ref_and_version_and_never_posts_unpublished_head() {
    let client = Client::fixture(vec![
        metadata(true),
        json!({"value":[]}),
        published(true),
        pull_request(true),
    ]);
    azure::create(
        &client,
        &repository(true),
        "Review change",
        "Body",
        "main",
        true,
        "feature/review",
        OID,
    )
    .await
    .unwrap();
    assert_eq!(
        client.requests()[3].endpoint,
        "pullrequests?api-version=7.1"
    );
    assert_eq!(
        client.requests()[3].body.as_ref().unwrap()["targetRefName"],
        "refs/heads/main"
    );
    let published = json!({"name":"feature/review-other","commit":{"commitId":OID}});
    let client = Client::fixture(vec![metadata(true), json!({"value":[]}), published]);
    assert_eq!(
        azure::create(
            &client,
            &repository(true),
            "Title",
            "Body",
            "main",
            false,
            "feature/review",
            OID
        )
        .await
        .unwrap_err()
        .code,
        "publish_required"
    );
    assert!(client
        .requests()
        .iter()
        .all(|request| request.method == "GET"));
}

#[tokio::test]
async fn lookup_propagates_auth_failures_and_rejects_duplicate_creation() {
    let error = || {
        ServiceError::new(
            "provider_auth_required",
            "Connect your review provider before continuing.",
            false,
        )
    };
    let client = Client::fixture_results(vec![Err(error())]);
    assert_eq!(
        bitbucket::snapshot(&client, &repository(false), "feature/review", None)
            .await
            .unwrap_err()
            .code,
        "provider_auth_required"
    );
    let client = Client::fixture_results(vec![Err(error())]);
    assert_eq!(
        azure::snapshot(&client, &repository(true), "feature/review", None)
            .await
            .unwrap_err()
            .code,
        "provider_auth_required"
    );
    let client = Client::fixture(vec![
        metadata(false),
        json!({"values":[pull_request(false)]}),
    ]);
    assert_eq!(
        bitbucket::create(
            &client,
            &repository(false),
            "Title",
            "Body",
            "main",
            false,
            "feature/review",
            OID
        )
        .await
        .unwrap_err()
        .code,
        "review_exists"
    );
    assert_eq!(client.requests().len(), 2);
    let client = Client::fixture(vec![metadata(true), json!({"value":[pull_request(true)]})]);
    assert_eq!(
        azure::create(
            &client,
            &repository(true),
            "Title",
            "Body",
            "main",
            false,
            "feature/review",
            OID
        )
        .await
        .unwrap_err()
        .code,
        "review_exists"
    );
    assert_eq!(client.requests().len(), 2);
}

#[tokio::test]
async fn provider_creation_unknown_response_never_retries_and_foreign_metadata_blocks_post() {
    let mut changed = pull_request(false);
    changed["source"]["commit"]["hash"] = json!("b".repeat(40));
    let client = Client::fixture(vec![
        metadata(false),
        json!({"values":[]}),
        published(false),
        changed,
    ]);
    assert_eq!(
        bitbucket::create(
            &client,
            &repository(false),
            "Title",
            "Body",
            "main",
            true,
            "feature/review",
            OID
        )
        .await
        .unwrap_err()
        .code,
        "provider_outcome_unknown"
    );
    assert_eq!(
        client
            .requests()
            .iter()
            .filter(|request| request.method == "POST")
            .count(),
        1
    );
    let mut foreign = metadata(true);
    foreign["project"]["name"] = json!("Another project");
    let client = Client::fixture(vec![foreign]);
    assert!(azure::create(
        &client,
        &repository(true),
        "Title",
        "Body",
        "main",
        true,
        "feature/review",
        OID
    )
    .await
    .is_err());
    assert_eq!(client.requests().len(), 1);
    assert_eq!(client.requests()[0].method, "GET");
    let client = Client::fixture(vec![]);
    assert!(azure::create(
        &client,
        &repository(true),
        "",
        "Body",
        "main",
        true,
        "feature/review",
        OID
    )
    .await
    .is_err());
    assert!(client.requests().is_empty());
}
