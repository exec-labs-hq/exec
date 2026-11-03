use super::archive_test_support::Fixture;
use super::*;
use crate::operation::OperationManager;

fn prepared() -> Fixture {
    Fixture::new(false)
}

async fn start(
    f: &Fixture,
    operations: &Arc<OperationManager>,
    title: &str,
    request: Option<&str>,
    user: &str,
) -> Result<OperationSnapshot, ServiceError> {
    start_create_worktree(
        operations.clone(),
        f.visible.clone(),
        if user == "user-2" {
            "repository-2"
        } else {
            "repository-1"
        }
        .into(),
        title.into(),
        request.map(str::to_string),
        f.store.clone(),
        user.into(),
    )
    .await
}

async fn settle(operations: &OperationManager, id: &str) -> OperationSnapshot {
    tokio::time::timeout(std::time::Duration::from_secs(20), async {
        loop {
            let status = operations.get(id).unwrap().unwrap();
            if status.state.is_terminal() {
                return status;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("operation settles")
}

fn thread_id(snapshot: &OperationSnapshot) -> String {
    snapshot.result.as_ref().unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
}

fn worktree_count(f: &Fixture) -> usize {
    super::archive_test_support::git(&f.repository, &["worktree", "list", "--porcelain"])
        .lines()
        .filter(|line| line.starts_with("worktree "))
        .count()
}

#[tokio::test]
async fn lost_response_retry_resolves_the_same_worktree_and_session_destination() {
    let f = prepared();
    let operations = Arc::new(OperationManager::default());
    let request = uuid::Uuid::new_v4().to_string();
    let first = start(&f, &operations, "Fix login", Some(&request), "user-1")
        .await
        .unwrap();
    let done = settle(&operations, &first.id).await;
    assert_eq!(done.state, OperationState::Succeeded, "{done:?}");
    // The response was lost: the caller retries with the same request id.
    let retry = start(&f, &operations, "Fix login", Some(&request), "user-1")
        .await
        .unwrap();
    assert_eq!(retry.state, OperationState::Succeeded);
    assert_eq!(thread_id(&retry), thread_id(&done));
    assert_eq!(retry.result, done.result);
    assert_eq!(
        worktree_count(&f),
        2,
        "project plus exactly one new worktree"
    );
}

#[tokio::test]
async fn retry_while_the_first_attempt_runs_does_not_start_a_second_worktree() {
    let f = prepared();
    let operations = Arc::new(OperationManager::default());
    let request = uuid::Uuid::new_v4().to_string();
    let first = start(&f, &operations, "Fix login", Some(&request), "user-1")
        .await
        .unwrap();
    let retry = start(&f, &operations, "Fix login", Some(&request), "user-1")
        .await
        .unwrap();
    let done = settle(&operations, &first.id).await;
    assert_eq!(done.state, OperationState::Succeeded, "{done:?}");
    let retried = if retry.id == first.id {
        done.clone()
    } else {
        retry
    };
    assert_eq!(thread_id(&retried), thread_id(&done));
    assert_eq!(worktree_count(&f), 2);
}

#[tokio::test]
async fn a_changed_request_with_the_same_id_is_refused() {
    let f = prepared();
    let operations = Arc::new(OperationManager::default());
    let request = uuid::Uuid::new_v4().to_string();
    let first = start(&f, &operations, "Fix login", Some(&request), "user-1")
        .await
        .unwrap();
    settle(&operations, &first.id).await;
    let error = start(&f, &operations, "Something else", Some(&request), "user-1")
        .await
        .unwrap_err();
    assert_eq!(error.code, "request_conflict");
    assert_eq!(worktree_count(&f), 2);
}

#[tokio::test]
async fn request_ids_are_validated_and_scoped_to_the_native_owner() {
    let f = prepared();
    let operations = Arc::new(OperationManager::default());
    let bad = start(&f, &operations, "t", Some("not-a-uuid"), "user-1")
        .await
        .unwrap_err();
    assert_eq!(bad.code, "invalid_request");
    let request = uuid::Uuid::new_v4().to_string();
    let other = start(&f, &operations, "t", Some(&request), "user-2")
        .await
        .unwrap_err();
    assert_eq!(other.code, "not_found");
    assert_ne!(
        super::worktree_request::stable_thread_id("user-1", &request).unwrap(),
        super::worktree_request::stable_thread_id("user-2", &request).unwrap()
    );
}

#[tokio::test]
async fn requests_without_an_id_keep_creating_distinct_worktrees() {
    let f = prepared();
    let operations = Arc::new(OperationManager::default());
    let a = start(&f, &operations, "A", None, "user-1").await.unwrap();
    let b = start(&f, &operations, "A", None, "user-1").await.unwrap();
    let (a, b) = (
        settle(&operations, &a.id).await,
        settle(&operations, &b.id).await,
    );
    assert_ne!(thread_id(&a), thread_id(&b));
}

#[test]
fn stable_ids_keep_128_bits_and_are_one_safe_path_component() {
    let request = uuid::Uuid::new_v4().to_string();
    let id = super::worktree_request::stable_thread_id("user-1", &request).unwrap();
    assert_eq!(id.len(), 35);
    assert!(id.starts_with("wt-") && id[3..].bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(crate::paths::safe_path_component(&id), id);
    assert_eq!(
        id,
        super::worktree_request::stable_thread_id("user-1", &request).unwrap()
    );
}

#[tokio::test]
async fn a_later_rename_neither_breaks_replay_nor_lets_the_new_title_match() {
    let f = prepared();
    let operations = Arc::new(OperationManager::default());
    let request = uuid::Uuid::new_v4().to_string();
    let first = start(&f, &operations, "Fix login", Some(&request), "user-1")
        .await
        .unwrap();
    let done = settle(&operations, &first.id).await;
    let id = thread_id(&done);
    f.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET title='Renamed by person' WHERE id=?1",
            [&id],
        )
        .unwrap();
    let replay = start(&f, &operations, "Fix login", Some(&request), "user-1")
        .await
        .unwrap();
    assert_eq!(thread_id(&replay), id);
    let renamed = start(
        &f,
        &operations,
        "Renamed by person",
        Some(&request),
        "user-1",
    )
    .await
    .unwrap_err();
    assert_eq!(renamed.code, "request_conflict");
    assert_eq!(worktree_count(&f), 2);
}

#[tokio::test]
async fn unfinished_requests_are_bounded_per_account_and_released_on_drop() {
    let f = prepared();
    let other = rusqlite_user_two(&f);
    let operations = Arc::new(OperationManager::default());
    let held = super::worktree_request::hold_slots_for_test(
        &other,
        super::worktree_request::MAX_IN_FLIGHT_PER_USER,
    );
    let request = uuid::Uuid::new_v4().to_string();
    let busy = start(&f, &operations, "t", Some(&request), &other)
        .await
        .unwrap_err();
    assert_eq!(
        (busy.code.as_str(), busy.retryable),
        ("worktree_requests_busy", true)
    );
    // Another account is unaffected, and nothing was created or persisted for the refusal.
    let ok = start(
        &f,
        &operations,
        "t",
        Some(&uuid::Uuid::new_v4().to_string()),
        "user-1",
    )
    .await
    .unwrap();
    assert_eq!(
        settle(&operations, &ok.id).await.state,
        OperationState::Succeeded
    );
    drop(held);
    let after = start(&f, &operations, "t", Some(&request), &other)
        .await
        .unwrap();
    assert_eq!(
        settle(&operations, &after.id).await.state,
        OperationState::Succeeded
    );
}

/// A second account owning a copy of the repository, so its requests pass the owner check.
fn rusqlite_user_two(f: &Fixture) -> String {
    let mut user = crate::store::tests::user();
    user.id = "user-2".into();
    user.email = "two@example.com".into();
    f.store.upsert_user(&user).unwrap();
    let mut repository = f
        .store
        .repository("user-1", "repository-1")
        .unwrap()
        .unwrap();
    repository.id = "repository-2".into();
    f.store.insert_repository("user-2", &repository).unwrap();
    "user-2".into()
}
