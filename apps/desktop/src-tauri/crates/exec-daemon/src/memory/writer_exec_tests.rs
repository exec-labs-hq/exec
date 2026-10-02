use super::*;
use crate::capabilities::{SessionAuthority, SessionControl};
use crate::wire::WireShellEffect;
use exec_domain::store::{PublicUser, Store};
use exec_domain::VerifiedPrincipal;
use tempfile::TempDir;

pub(super) struct NoopControl;

impl SessionControl for NoopControl {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        false
    }

    fn request_shell_effect(&self, _: String, _: u64, _: WireShellEffect) -> bool {
        false
    }
}

pub(super) fn principal(user_id: &str) -> VerifiedPrincipal {
    VerifiedPrincipal {
        user_id: user_id.to_owned(),
        organization_id: None,
        organization_role: None,
    }
}

pub(super) fn seed_user(store: &Store, user_id: &str) {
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

pub(super) fn fixture() -> (WriterExecutor, Arc<SessionAuthority>, TempDir) {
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
    assert_eq!(
        result,
        Err(WriterError::Unavailable(WriterUnavailable::AccountChanged))
    );
}

#[tokio::test]
async fn writer_run_directory_contains_no_story_file() {
    let directory = std::env::temp_dir().join(format!("memory-writer-{}", Uuid::new_v4()));
    prepare_run(&directory).await.unwrap();
    let entries = std::fs::read_dir(&directory).unwrap().count();
    std::fs::remove_dir_all(&directory).unwrap();
    assert_eq!(entries, 0);
}

mod repair {
    use super::*;
    use std::cell::Cell;

    const GOOD: &str = r#"{"lesson":null,"evidence_event_ids":[],"decision":null,"reason":"x"}"#;

    fn story() -> Value {
        serde_json::json!({ "scope_kind": "project", "scope_id": "p1", "events": [] })
    }

    /// Runs the repair flow, returning its result and how many times the agent
    /// was asked again.
    async fn settle(
        first: Result<String, WriterError>,
        second: Result<String, WriterError>,
    ) -> (Result<DraftedLesson, WriterError>, u32) {
        let asked = Cell::new(0);
        let result = settle_with_one_repair(first, &story(), "agent", |_| {
            asked.set(asked.get() + 1);
            std::future::ready(second)
        })
        .await;
        (result, asked.get())
    }

    #[tokio::test]
    async fn a_good_first_answer_is_never_repaired() {
        let (result, asked) = settle(Ok(GOOD.into()), Ok(GOOD.into())).await;
        assert!(result.is_ok());
        assert_eq!(asked, 0);
    }

    #[tokio::test]
    async fn unparseable_text_and_missing_text_each_get_one_more_try() {
        for first in [
            Ok("not json".to_owned()),
            Err(WriterError::BadOutput(
                "writer answer was unavailable".into(),
            )),
        ] {
            let (result, asked) = settle(first, Ok(GOOD.into())).await;
            assert!(result.is_ok());
            assert_eq!(asked, 1);
        }
    }

    #[tokio::test]
    async fn a_second_bad_answer_is_final() {
        let (result, asked) = settle(Ok("nope".into()), Ok("still nope".into())).await;
        assert!(matches!(result, Err(WriterError::BadOutput(_))));
        assert_eq!(asked, 1);
    }

    #[tokio::test]
    async fn an_unavailable_agent_is_not_asked_again() {
        let unavailable = WriterError::Unavailable(WriterUnavailable::SignedOut);
        let (result, asked) = settle(Err(unavailable.clone()), Ok(GOOD.into())).await;
        assert_eq!(result, Err(unavailable));
        assert_eq!(asked, 0);
    }
}
