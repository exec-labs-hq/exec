use serde_json::json;

use super::super::client::Client;
use super::super::provider_lookup_tests::fixtures::{
    metadata, published, pull_request, repository, OID,
};
use super::super::{azure, bitbucket};

#[tokio::test]
async fn bitbucket_multiple_open_pull_requests_require_explicit_selection() {
    let raw = pull_request(false);
    let mut second = raw.clone();
    second["id"] = json!(8);
    let client = Client::fixture(vec![
        metadata(false),
        json!({"values":[raw.clone(),second]}),
        raw.clone(),
        json!({"values":[]}),
        raw,
    ]);
    assert_eq!(
        bitbucket::snapshot(&client, &repository(false), "feature/review", None)
            .await
            .unwrap_err()
            .code,
        "review_ambiguous"
    );
    assert_eq!(client.requests().len(), 2);
    let endpoint = client.requests()[1].endpoint.clone();
    let url = url::Url::parse(&format!("https://example.test/{endpoint}")).unwrap();
    assert!(url
        .query_pairs()
        .any(|(key, value)| key == "pagelen" && value.parse::<u32>().unwrap() >= 2));
}

#[tokio::test]
async fn azure_multiple_open_pull_requests_require_explicit_selection() {
    let raw = pull_request(true);
    let mut second = raw.clone();
    second["pullRequestId"] = json!(8);
    let client = Client::fixture(vec![
        metadata(true),
        json!({"value":[raw.clone(),second]}),
        raw.clone(),
        json!({"value":[]}),
        json!({"value":[]}),
        raw,
    ]);
    assert_eq!(
        azure::snapshot(&client, &repository(true), "feature/review", None)
            .await
            .unwrap_err()
            .code,
        "review_ambiguous"
    );
    assert_eq!(client.requests().len(), 2);
    let endpoint = client.requests()[1].endpoint.clone();
    let url = url::Url::parse(&format!("https://example.test/{endpoint}")).unwrap();
    assert!(url
        .query_pairs()
        .any(|(key, value)| key == "$top" && value.parse::<u32>().unwrap() >= 2));
}

#[tokio::test]
async fn bitbucket_lookup_uses_canonical_repository_spelling_from_metadata() {
    let mut identity = repository(false);
    identity.owner = "TEAM".into();
    identity.repository = "REPO".into();
    let client = Client::fixture(vec![metadata(false), json!({"values":[]})]);
    bitbucket::snapshot(&client, &identity, "feature/review", None)
        .await
        .unwrap();
    let endpoint = client.requests()[1].endpoint.clone();
    let url = url::Url::parse(&format!("https://example.test/{endpoint}")).unwrap();
    let filter = url
        .query_pairs()
        .find(|(key, _)| key == "q")
        .unwrap()
        .1
        .into_owned();
    assert!(filter.contains("source.repository.full_name=\"team/repo\""));
    let client = Client::fixture(vec![
        metadata(false),
        json!({"values":[]}),
        published(false),
        pull_request(false),
    ]);
    bitbucket::create(
        &client,
        &identity,
        "Title",
        "Body",
        "main",
        true,
        "feature/review",
        OID,
    )
    .await
    .unwrap();
    let endpoint = client.requests()[1].endpoint.clone();
    let url = url::Url::parse(&format!("https://example.test/{endpoint}")).unwrap();
    let filter = url
        .query_pairs()
        .find(|(key, _)| key == "q")
        .unwrap()
        .1
        .into_owned();
    assert!(filter.contains("source.repository.full_name=\"team/repo\""));
}

#[tokio::test]
async fn bitbucket_creation_does_not_claim_success_when_draft_was_ignored() {
    let mut created = pull_request(false);
    created["draft"] = json!(false);
    let client = Client::fixture(vec![
        metadata(false),
        json!({"values":[]}),
        published(false),
        created,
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
}

#[tokio::test]
async fn azure_creation_does_not_claim_success_when_draft_was_ignored() {
    let mut created = pull_request(true);
    created["isDraft"] = json!(false);
    let client = Client::fixture(vec![
        metadata(true),
        json!({"value":[]}),
        published(true),
        created,
    ]);
    assert_eq!(
        azure::create(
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
}

#[tokio::test]
async fn azure_publication_uses_exact_branch_lookup_despite_many_prefix_matches() {
    let decoys = (0..1_000)
        .map(|index| json!({"name":format!("refs/heads/feature/review-{index}"),"objectId":OID}))
        .collect::<Vec<_>>();
    // The exact endpoint returns the requested branch, regardless of how many
    // other names share its prefix. A prefix-list implementation fails here.
    let exact = json!({"name":"feature/review","commit":{"commitId":OID},"value":decoys});
    let client = Client::fixture(vec![
        metadata(true),
        json!({"value":[]}),
        exact,
        pull_request(true),
    ]);
    azure::create(
        &client,
        &repository(true),
        "Title",
        "Body",
        "main",
        true,
        "feature/review",
        OID,
    )
    .await
    .unwrap();
    let endpoint = client.requests()[2].endpoint.clone();
    let url = url::Url::parse(&format!("https://example.test/{endpoint}")).unwrap();
    assert_eq!(url.path(), "/stats/branches");
    assert!(url
        .query_pairs()
        .any(|(key, value)| key == "name" && value == "feature/review"));
    assert!(!url
        .query_pairs()
        .any(|(key, _)| key == "$top" || key == "filter"));
}
