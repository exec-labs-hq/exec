use super::{normalize, repository};
use serde_json::json;

#[test]
fn github_remote_scope_refuses_other_hosts_and_injected_paths() {
    for input in [
        "git@github.com:owner/project.git",
        "https://github.com/owner/project.git",
        "ssh://git@github.com/owner/project.git",
    ] {
        assert_eq!(repository::parse_remote(input).unwrap(), "owner/project");
    }
    for input in [
        "https://github.com.evil.test/o/r",
        "https://example.com/o/r",
        "git@github.com:o/r/extra",
        "https://github.com/o/..",
        "https://github.com/o/r?x=1",
        "https://github.com/o/%2Fr",
        "-r",
    ] {
        assert!(repository::parse_remote(input).is_err(), "{input}");
    }
}

#[test]
fn dot_prefixed_repository_names_are_valid_but_dot_segments_are_not() {
    assert_eq!(
        repository::parse_remote("git@github.com:owner/.github.git").unwrap(),
        "owner/.github"
    );
    for input in [
        "https://github.com/owner/.",
        "https://github.com/owner/..",
        "https://github.com/.owner/project",
        "https://github.com/owner/.git",
    ] {
        assert!(repository::parse_remote(input).is_err(), "{input}");
    }
}

#[test]
fn hostile_action_fields_and_unknown_actions_are_refused() {
    use super::PullRequestAction;
    assert!(serde_json::from_value::<PullRequestAction>(
        json!({"kind":"comment","number":1,"body":"ok","repo":"foreign/repo"})
    )
    .is_err());
    assert!(serde_json::from_value::<PullRequestAction>(
        json!({"kind":"shell","command":"echo bad"})
    )
    .is_err());
    assert!(repository::text("\0", 100, true).is_err());
    assert!(repository::oid("-p").is_err());
    assert!(repository::number(0).is_err());
    assert!(repository::node_id("PRRT_abc(){}").is_err());
}

#[test]
fn review_threads_preserve_deleted_authors_and_next_page_cursors() {
    let node = json!({"id":"thread1","path":"src/main.rs","line":4,"isResolved":true,"isOutdated":false,
        "comments":{"nodes":[{"id":"comment1","databaseId":19,"author":null,"body":"Please simplify.","url":"https://github.com/o/r/pull/1#discussion_r19","createdAt":"2026-11-18T00:00:00Z","path":"src/main.rs","line":4,"diffHunk":"@@ -4 +4 @@"}],"pageInfo":{"hasNextPage":true,"endCursor":"cursor2"}}});
    let normalized = normalize::thread(&node);
    assert_eq!(normalized["comments"][0]["author"], "ghost");
    assert_eq!(normalized["comments"][0]["databaseId"], 19);
    assert_eq!(normalized["pageInfo"]["endCursor"], "cursor2");
    assert_eq!(normalized["isResolved"], true);
}

#[test]
fn connection_rejects_silent_truncation_without_continuation_cursor() {
    let invalid = json!({"nodes":[],"pageInfo":{"hasNextPage":true,"endCursor":null}});
    assert!(normalize::connection(&invalid, normalize::comment).is_err());
    let valid = json!({"nodes":[],"pageInfo":{"hasNextPage":false,"endCursor":null}});
    assert!(normalize::connection(&valid, normalize::comment).is_ok());
}

#[test]
fn status_contexts_and_check_runs_share_stable_fields() {
    let status = normalize::check(
        &json!({"context":"CI","state":"SUCCESS","targetUrl":"https://github.com/o/r/actions/runs/1"}),
    );
    assert_eq!(status["name"], "CI");
    assert_eq!(status["conclusion"], "SUCCESS");
    let run = normalize::check(
        &json!({"name":"lint","status":"COMPLETED","conclusion":"FAILURE","detailsUrl":"https://github.com/o/r/actions/runs/2"}),
    );
    assert_eq!(run["status"], "COMPLETED");
    assert_eq!(run["conclusion"], "FAILURE");
}

#[test]
fn pending_checks_keep_nullable_github_fields_out_of_the_ui_contract() {
    let pending = normalize::check(
        &json!({"name":"build","status":"IN_PROGRESS","conclusion":null,"detailsUrl":null}),
    );
    assert_eq!(pending["conclusion"], "");
    assert_eq!(pending["detailsUrl"], "");
}

#[test]
fn pull_request_snapshot_is_typed_and_preserves_every_collection_cursor() {
    let empty = json!({"nodes":[],"pageInfo":{"hasNextPage":false,"endCursor":null}});
    let node = json!({"number":17,"title":"Improve review","body":"Review scope","url":"https://github.com/o/r/pull/17",
        "state":"OPEN","isDraft":false,"baseRefName":"main","headRefName":"feature","headRefOid":"a".repeat(40),
        "mergeable":"MERGEABLE","reviewDecision":null,"comments":empty,"reviews":empty,"reviewThreads":empty,"files":empty,
        "commits":{"nodes":[{"commit":{"statusCheckRollup":null}}]}});
    let normalized = normalize::snapshot(node).unwrap();
    let snapshot: super::snapshot_types::PullRequestDetails =
        serde_json::from_value(normalized).unwrap();
    assert_eq!(snapshot.number, 17);
    assert_eq!(snapshot.review_decision, "");
    assert!(!snapshot.page_info.checks.has_next_page);
    assert!(!snapshot.page_info.comments.has_next_page);
    assert!(!snapshot.page_info.threads.has_next_page);
    assert!(!snapshot.page_info.files.has_next_page);
    assert!(!snapshot.page_info.reviews.has_next_page);
}

#[test]
fn reply_target_checks_both_pull_request_number_and_repository() {
    let comment = json!({"pull_request_url":"https://api.github.com/repos/OWNER/Repo/pulls/17"});
    assert!(repository::comment_belongs_to_pr(
        &comment,
        "owner/repo",
        17
    ));
    assert!(!repository::comment_belongs_to_pr(
        &comment,
        "owner/other",
        17
    ));
    assert!(!repository::comment_belongs_to_pr(
        &comment,
        "owner/repo",
        18
    ));
    assert!(!repository::comment_belongs_to_pr(
        &json!({"pull_request_url":"https://evil.test/repos/owner/repo/pulls/17"}),
        "owner/repo",
        17
    ));
}

#[test]
fn fork_target_prefers_explicit_upstream_then_verified_parent() {
    let metadata = json!({"fork":true,"parent":{"full_name":"upstream/project"}});
    assert_eq!(
        super::identity::select_base("person/project", Some("team/project"), Some(&metadata))
            .unwrap(),
        "team/project"
    );
    assert_eq!(
        super::identity::select_base("person/project", None, Some(&metadata)).unwrap(),
        "upstream/project"
    );
    assert_eq!(
        super::identity::select_base("person/project", None, Some(&json!({"fork":false}))).unwrap(),
        "person/project"
    );
    assert!(super::identity::select_base(
        "person/project",
        None,
        Some(&json!({"fork":true,"parent":{"full_name":"evil/../../target"}}))
    )
    .is_err());
    assert!(
        super::identity::select_base("person/project", None, Some(&json!({"fork":true}))).is_err()
    );
}

#[test]
fn fork_creation_namespaces_the_head_and_preserves_same_organization_repository() {
    let payload = super::create::payload(
        "person/fork",
        "feature/reviews",
        "Title",
        "Body",
        "main",
        true,
    )
    .unwrap();
    assert_eq!(payload["head"], "person:feature/reviews");
    assert_eq!(payload["head_repo"], "fork");
    assert_eq!(payload["base"], "main");
    assert_eq!(payload["draft"], true);
}

#[test]
fn branch_pr_lookup_selects_origin_fork_and_refuses_ambiguous_matches() {
    let data = json!({"repository":{"pullRequests":{"nodes":[{"number":17,"headRepository":{"nameWithOwner":"person/fork"}},{"number":18,"headRepository":{"nameWithOwner":"other/fork"}}],"pageInfo":{"hasNextPage":false}}}});
    assert_eq!(
        super::query::select_number(&data, "person/fork").unwrap(),
        Some(17)
    );
    assert_eq!(
        super::query::select_number(&data, "unknown/fork").unwrap(),
        None
    );
    let mut ambiguous = data;
    ambiguous["repository"]["pullRequests"]["nodes"][1]["headRepository"]["nameWithOwner"] =
        json!("person/fork");
    assert!(super::query::select_number(&ambiguous, "person/fork").is_err());
}

#[test]
fn submitting_review_requires_the_commit_that_was_actually_reviewed() {
    assert!(serde_json::from_value::<super::PullRequestAction>(
        json!({"kind":"review","number":17,"event":"APPROVE","body":"Looks good"})
    )
    .is_err());
}

#[test]
fn stale_review_and_check_snapshots_require_a_refresh() {
    let pr = json!({"headRefOid":"a".repeat(40)});
    assert!(super::actions::require_head(&pr, &"a".repeat(40)).is_ok());
    assert_eq!(
        super::actions::require_head(&pr, &"b".repeat(40))
            .unwrap_err()
            .code,
        "github_head_changed"
    );
}

#[test]
fn uncertain_mutation_outcomes_require_inspection_before_another_submission() {
    let read_error = super::process::mutation_error(super::process::unavailable(), false);
    assert!(read_error.retryable);
    let mutation_error = super::process::mutation_error(super::process::unavailable(), true);
    assert_eq!(mutation_error.code, "github_outcome_unknown");
    assert!(!mutation_error.retryable);
    let permission = crate::reliability::ServiceError::new("github_permission", "No access", false);
    assert_eq!(
        super::process::mutation_error(permission, true).code,
        "github_permission"
    );
}

#[test]
fn creation_requires_the_viewed_commit_to_be_published_on_the_origin_branch() {
    let expected = "a".repeat(40);
    let old = "b".repeat(40);
    assert!(super::create::validate_published_head(&expected, &expected, Some(&expected)).is_ok());
    assert_eq!(
        super::create::validate_published_head(&expected, &expected, Some(&old))
            .unwrap_err()
            .code,
        "github_publish_required"
    );
    assert_eq!(
        super::create::validate_published_head(&expected, &expected, None)
            .unwrap_err()
            .code,
        "github_publish_required"
    );
    assert_eq!(
        super::create::validate_published_head(&expected, &old, Some(&expected))
            .unwrap_err()
            .code,
        "github_head_changed"
    );
}

#[tokio::test]
async fn transient_upstream_remote_failure_is_not_masked_as_missing_upstream() {
    let broken = tempfile::tempdir().unwrap();
    std::fs::write(broken.path().join(".git"), "gitdir: /nonexistent/git/dir\n").unwrap();
    let budget = super::process::Budget::new();
    let raw = repository::remote(broken.path(), "upstream", &budget).await;
    let resolved = super::identity::optional_upstream(raw);
    assert!(
        resolved.is_err(),
        "corrupt/failed upstream lookup must not silently fall back to None"
    );
}
