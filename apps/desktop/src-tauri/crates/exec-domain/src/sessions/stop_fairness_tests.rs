//! Failed oldest stops cannot prevent a later owned stop from completing.
use super::effects::*;
use super::service::SessionService;
use super::spec::AgentStartSpec;
use super::worker::CancelToken;
use crate::auth_session::{AccountError, AccountLease, AuthSessionPort};
use crate::loops::failure::PauseCode;
use std::sync::{Arc, Mutex};
struct Closers {
    calls: Mutex<Vec<String>>,
}
impl AuthSessionPort for Closers {
    fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
        Ok(Some(AccountLease {
            user_id: "user-1".into(),
            epoch: 1,
        }))
    }
}
impl SessionEffects for Closers {
    fn now_ms(&self) -> i64 {
        1000
    }
    fn close_conversation(&self, _: &str, id: &str) -> Result<(), StartFailure> {
        self.calls.lock().unwrap().push(id.into());
        if id.starts_with("fail") {
            Err(StartFailure::new(
                PauseCode::CloseFailed,
                "fixture permanent failure",
            ))
        } else {
            Ok(())
        }
    }
    fn requirements(&self, _: &str, _: &AgentStartSpec) -> Result<(), StartFailure> {
        unreachable!()
    }
    fn repository_path(&self, _: &str, _: &str) -> Result<String, StartFailure> {
        unreachable!()
    }
    fn resolve_base(
        &self,
        _: &str,
        _: &str,
        _: &CancelToken,
    ) -> Result<ResolvedBase, StartFailure> {
        unreachable!()
    }
    fn plan_worktree(&self, _: &str, _: &str, _: &str) -> Result<Reservation, StartFailure> {
        unreachable!()
    }
    fn existing_workspace(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: Option<&str>,
    ) -> Result<Reservation, StartFailure> {
        unreachable!()
    }
    fn verify_worktree(&self, _: &str, _: &Reservation, _: &str) -> WorktreeCheck {
        unreachable!()
    }
    fn create_worktree(
        &self,
        _: &str,
        _: &Reservation,
        _: &str,
        _: &CancelToken,
    ) -> Result<(), StartFailure> {
        unreachable!()
    }
    fn scaffold(&self, _: &str) -> Result<(), StartFailure> {
        unreachable!()
    }
    fn record_thread(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: &str,
        _: &Reservation,
        _: Option<&str>,
    ) -> Result<(), StartFailure> {
        unreachable!()
    }
    fn conversation_exists(&self, _: &str, _: &str) -> bool {
        unreachable!()
    }
    fn spawn_session(&self, _: &SpawnRequest) -> Result<(), StartFailure> {
        unreachable!()
    }
    fn prompt_state(&self, _: &str, _: &str) -> PromptState {
        unreachable!()
    }
    fn send_prompt(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: Option<&str>,
        _: &CancelToken,
    ) -> Result<(), StartFailure> {
        unreachable!()
    }
}
#[test]
fn five_permanent_failures_cannot_starve_the_sixth_stop_and_wrap_back() {
    let store = super::worker_fixtures::store();
    let effects = Arc::new(Closers {
        calls: Mutex::default(),
    });
    for i in 0..6 {
        let conversation = if i < 5 {
            format!("fail-{i}")
        } else {
            "success".into()
        };
        store.lock_connection().unwrap().execute(
   "INSERT INTO agent_start_requests(idempotency_key,user_id,repository_id,spec_json,spec_sha256,thread_id,conversation_id,
    state,lease_epoch,deadline_at_ms,tags,created_at_ms,updated_at_ms,stop_requested_at_ms)
    VALUES(?1,'user-1','repo-1','{}',?2,'thread',?3,'prompted',1,100000,'[]',1,1,100)",
    rusqlite::params![format!("stop-{i}"),"a".repeat(64),conversation]).unwrap();
    }
    let service = SessionService::new(store, effects.clone());
    assert!(service.run_stops_checked().is_err());
    assert_eq!(effects.calls.lock().unwrap().len(), 5);
    assert!(service.run_stops_checked().unwrap());
    assert!(service
        .store
        .start_request("stop-5")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_some());
    for i in 0..5 {
        assert!(service
            .store
            .start_request(&format!("stop-{i}"))
            .unwrap()
            .unwrap()
            .closed_at_ms
            .is_none());
    }
    assert!(
        service.run_stops_checked().is_err(),
        "wrap must retry earlier pending work"
    );
}
