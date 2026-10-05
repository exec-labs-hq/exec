//! A recording fake of every outside effect, with hooks to crash or interfere.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::sync::Mutex;

use super::effects::*;
use super::spec::AgentStartSpec;
use super::worker::CancelToken;
use crate::loops::failure::PauseCode;
use crate::store::Store;

type Hook = Box<dyn Fn(&str) + Send + Sync>;

pub struct FakeEffects {
    pub account: Mutex<Option<crate::auth_session::AccountLease>>,
    pub store: Arc<Store>,
    pub tokens: Mutex<HashMap<String, String>>,
    pub log: Mutex<Vec<String>>,
    pub clock: AtomicI64,
    pub fail_at: Mutex<Option<(&'static str, StartFailure)>>,
    pub worktree: Mutex<WorktreeCheck>,
    pub prompt: Mutex<PromptState>,
    pub conversations: Mutex<HashSet<String>>,
    pub spawned_with: Mutex<Vec<SpawnRequest>>,
    pub hook: Mutex<Option<Hook>>,
}

impl FakeEffects {
    pub fn new(store: Arc<Store>, now_ms: i64) -> Self {
        Self {
            account: Mutex::new(Some(crate::auth_session::AccountLease {
                user_id: "user-1".into(),
                epoch: 1,
            })),
            store,
            tokens: Mutex::default(),
            log: Mutex::default(),
            clock: AtomicI64::new(now_ms),
            fail_at: Mutex::default(),
            worktree: Mutex::new(WorktreeCheck::Create),
            prompt: Mutex::new(PromptState::NotSent),
            conversations: Mutex::default(),
            spawned_with: Mutex::default(),
            hook: Mutex::default(),
        }
    }

    pub fn calls(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }

    pub fn count(&self, name: &str) -> usize {
        self.calls()
            .iter()
            .filter(|call| call.as_str() == name)
            .count()
    }

    pub fn fail(&self, at: &'static str, code: PauseCode, detail: &str) {
        *self.fail_at.lock().unwrap() = Some((at, StartFailure::new(code, detail)));
    }

    pub fn on_effect(&self, hook: impl Fn(&str) + Send + Sync + 'static) {
        *self.hook.lock().unwrap() = Some(Box::new(hook));
    }

    fn enter(&self, name: &'static str) -> Result<(), StartFailure> {
        self.log.lock().unwrap().push(name.to_string());
        if let Some(hook) = self.hook.lock().unwrap().as_ref() {
            hook(name);
        }
        match self.fail_at.lock().unwrap().as_ref() {
            Some((at, failure)) if *at == name => Err(failure.clone()),
            _ => Ok(()),
        }
    }
}

impl FakeEffects {
    fn insert_thread(&self, thread_id: &str) {
        self.store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT OR IGNORE INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
                 VALUES(?1,'repo-1','user-1','Loop',1,1,1,?1,'/work')",
                [thread_id],
            )
            .unwrap();
    }

    pub fn token_for(&self, conversation_id: &str) -> String {
        self.tokens.lock().unwrap()[conversation_id].clone()
    }
}

impl SessionEffects for FakeEffects {
    fn now_ms(&self) -> i64 {
        self.clock.load(Ordering::SeqCst)
    }

    fn requirements(&self, _: &str, _: &AgentStartSpec) -> Result<(), StartFailure> {
        self.enter("requirements")
    }

    fn repository_path(&self, _: &str, _: &str) -> Result<String, StartFailure> {
        Ok("/repo".into())
    }

    fn resolve_base(
        &self,
        _: &str,
        _: &str,
        _: &CancelToken,
    ) -> Result<ResolvedBase, StartFailure> {
        self.enter("resolve_base")?;
        Ok(ResolvedBase {
            sha: "abc123".into(),
        })
    }

    fn plan_worktree(
        &self,
        _: &str,
        _: &str,
        thread_id: &str,
    ) -> Result<Reservation, StartFailure> {
        self.enter("plan_worktree")?;
        Ok(Reservation {
            path: format!("/work/{thread_id}"),
            branch: thread_id.to_string(),
        })
    }

    fn existing_workspace(
        &self,
        _: &str,
        _: &str,
        thread_id: &str,
        _: Option<&str>,
    ) -> Result<Reservation, StartFailure> {
        self.enter("existing_workspace")?;
        self.insert_thread(thread_id);
        Ok(Reservation {
            path: format!("/work/{thread_id}"),
            branch: thread_id.to_string(),
        })
    }

    fn verify_worktree(&self, _: &str, _: &Reservation, _: &str) -> WorktreeCheck {
        self.log.lock().unwrap().push("verify_worktree".into());
        *self.worktree.lock().unwrap()
    }

    fn create_worktree(
        &self,
        _: &str,
        _: &Reservation,
        _: &str,
        _: &CancelToken,
    ) -> Result<(), StartFailure> {
        self.enter("create_worktree")
    }

    fn scaffold(&self, _: &str) -> Result<(), StartFailure> {
        self.enter("scaffold")
    }

    fn record_thread(
        &self,
        _: &str,
        _: &str,
        thread_id: &str,
        _: &str,
        _: &Reservation,
        _: Option<&str>,
    ) -> Result<(), StartFailure> {
        self.enter("record_thread")?;
        self.insert_thread(thread_id);
        Ok(())
    }

    fn conversation_exists(&self, _: &str, conversation_id: &str) -> bool {
        self.conversations.lock().unwrap().contains(conversation_id)
    }

    fn spawn_session(&self, request: &SpawnRequest) -> Result<(), StartFailure> {
        self.enter("spawn_session")?;
        self.store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT OR IGNORE INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
                 VALUES(?1,?2,?3,'Loop',?4,1,1)",
                rusqlite::params![request.conversation_id, request.thread_id, request.user_id, request.harness_id],
            )
            .unwrap();
        let token = self
            .store
            .issue_conversation_capability(
                &request.user_id,
                &request.thread_id,
                &request.conversation_id,
                request.capability.run_id.as_deref(),
                request.capability.deadline_at_ms,
                self.now_ms(),
            )
            .map_err(|error| StartFailure::new(PauseCode::InternalError, error))?;
        self.tokens
            .lock()
            .unwrap()
            .insert(request.conversation_id.clone(), token);
        self.conversations
            .lock()
            .unwrap()
            .insert(request.conversation_id.clone());
        self.spawned_with.lock().unwrap().push(request.clone());
        Ok(())
    }

    fn prompt_state(&self, _: &str, _: &str) -> PromptState {
        *self.prompt.lock().unwrap()
    }

    fn send_prompt(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: Option<&str>,
        _: &CancelToken,
    ) -> Result<(), StartFailure> {
        self.enter("send_prompt")
    }

    fn close_conversation(&self, _: &str, conversation_id: &str) -> Result<(), StartFailure> {
        self.enter("close_conversation")?;
        self.conversations.lock().unwrap().remove(conversation_id);
        Ok(())
    }
}

impl crate::auth_session::AuthSessionPort for FakeEffects {
    fn current_account(
        &self,
    ) -> Result<Option<crate::auth_session::AccountLease>, crate::auth_session::AccountError> {
        Ok(self.account.lock().unwrap().clone())
    }
}
