use super::*;
use crate::capabilities::{SessionAuthority, SessionControl};
use crate::wire::WireShellEffect;
use exec_domain::store::{PublicUser, Store};
use exec_domain::VerifiedPrincipal;
use tempfile::TempDir;

struct NoopControl;

impl SessionControl for NoopControl {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        false
    }

    fn request_shell_effect(&self, _: String, _: u64, _: WireShellEffect) -> bool {
        false
    }
}

fn principal(user_id: &str) -> VerifiedPrincipal {
    VerifiedPrincipal {
        user_id: user_id.to_owned(),
        organization_id: None,
        organization_role: None,
    }
}

fn seed_user(store: &Store, user_id: &str) {
    store
        .upsert_user(&PublicUser {
            id: user_id.to_owned(),
            email: format!("{user_id}@example.test"),
            email_verified: true,
            display_name: user_id.to_owned(),
            given_name: String::new(),
            family_name: String::new(),
            avatar_url: String::new(),
        })
        .expect("seed user");
}

fn fixture() -> (WriterExecutor, Arc<SessionAuthority>, TempDir) {
    let directory = tempfile::tempdir().expect("temporary root");
    let store = Arc::new(Store::open_in_memory().expect("in-memory store"));
    seed_user(&store, "user-a");
    seed_user(&store, "user-z");
    let runtime = Arc::new(HarnessHostRuntime::new(
        store.clone(),
        directory.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let sessions = SessionAuthority::new();
    let writer = WriterExecutor::new(runtime, sessions.clone(), directory.path());
    (writer, sessions, directory)
}

#[test]
fn writer_uses_current_account_not_first_persisted_user() {
    let (writer, sessions, _directory) = fixture();
    sessions.bind(
        "connection".into(),
        Some(principal("user-z")),
        1,
        Arc::new(NoopControl),
    );
    assert_eq!(writer.current_user_id().as_deref(), Some("user-z"));
}

#[test]
fn writer_does_not_use_persisted_account_after_sign_out() {
    let (writer, sessions, _directory) = fixture();
    sessions.bind(
        "connection".into(),
        Some(principal("user-z")),
        1,
        Arc::new(NoopControl),
    );
    sessions.update("connection", 2, None);
    assert_eq!(writer.current_user_id(), None);
}

#[tokio::test]
async fn switched_account_cannot_open_fallback_writer_session() {
    let (writer, sessions, directory) = fixture();
    sessions.bind(
        "connection".into(),
        Some(principal("user-z")),
        1,
        Arc::new(NoopControl),
    );
    sessions.update("connection", 2, Some(principal("user-a")));
    let candidate = WriterCandidate {
        harness_id: "claude_code".into(),
        model_id: None,
        model_effort: None,
    };
    let request = WriterRequest {
        job_id: "job".into(),
        story: serde_json::json!({}),
        similar: Vec::new(),
        route: vec![candidate.clone()],
    };
    let result = writer
        .run_candidate(
            "user-z",
            directory.path(),
            &request,
            &request.story,
            "",
            candidate,
        )
        .await;
    assert!(matches!(result, Err(WriterError::Unavailable)));
}

#[test]
fn retryable_output_failure_keeps_fallback_available() {
    let error = ServiceError::new("harness_request_timeout", "timed out", true);
    assert_eq!(writer_output_failure(error), WriterError::Unavailable);
}

#[test]
fn missing_answer_uses_the_one_repair_attempt() {
    let error = ServiceError::new("harness_request_failed", "missing answer", false);
    assert!(matches!(
        writer_output_failure(error),
        WriterError::BadOutput(_)
    ));
}

#[tokio::test]
async fn writer_run_directory_contains_no_story_file() {
    let directory = std::env::temp_dir().join(format!("memory-writer-{}", Uuid::new_v4()));
    prepare_run(&directory).await.unwrap();
    let entries = std::fs::read_dir(&directory).unwrap().count();
    std::fs::remove_dir_all(&directory).unwrap();
    assert_eq!(entries, 0);
}
