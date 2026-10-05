//! The hub's authority over conversation capabilities, answered from the Store.

use std::sync::Arc;

use exec_domain::store::mcp_capabilities::ConversationScope as StoredScope;
use exec_domain::store::Store;
use exec_domain::Clock;
use exec_domain::SystemClock;
use exec_mcp_hub::{CapabilityAuthority, ConversationScope};

pub(crate) struct StoreAuthority {
    store: Arc<Store>,
    clock: Arc<SystemClock>,
}

impl StoreAuthority {
    pub(crate) fn new(store: Arc<Store>, clock: Arc<SystemClock>) -> Arc<Self> {
        Arc::new(Self { store, clock })
    }
}

impl CapabilityAuthority for StoreAuthority {
    fn verify(&self, token: &str) -> Option<ConversationScope> {
        let stored = self
            .store
            .verify_conversation_capability(token, self.clock.now_millis())
            .ok()??;
        Some(ConversationScope {
            user_id: stored.user_id,
            thread_id: stored.thread_id,
            conversation_id: stored.conversation_id,
            run_id: stored.run_id,
            capability_id: stored.capability_id,
        })
    }

    fn still_valid(&self, scope: &ConversationScope) -> bool {
        self.store.conversation_capability_valid(
            &StoredScope {
                user_id: scope.user_id.clone(),
                thread_id: scope.thread_id.clone(),
                conversation_id: scope.conversation_id.clone(),
                run_id: scope.run_id.clone(),
                capability_id: scope.capability_id.clone(),
            },
            self.clock.now_millis(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store_with_conversation() -> Arc<Store> {
        let store = Arc::new(Store::open_in_memory().unwrap());
        store
            .lock_connection()
            .unwrap()
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
                   VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
                   VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
                 INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
                   VALUES('conv-1','thread-1','user-1','One','codex',1,1);",
            )
            .unwrap();
        store
    }

    #[test]
    fn a_token_verifies_until_it_is_revoked() {
        let store = store_with_conversation();
        let clock = Arc::new(SystemClock);
        let now = clock.now_millis();
        let token = store
            .issue_conversation_capability("user-1", "thread-1", "conv-1", None, now + 60_000, now)
            .unwrap();
        let authority = StoreAuthority::new(store.clone(), clock);
        let scope = authority.verify(&token).expect("a valid token");
        assert_eq!(scope.conversation_id, "conv-1");
        assert!(authority.still_valid(&scope));
        assert!(authority.verify("guess").is_none());
        store.revoke_conversation_capability("conv-1", now).unwrap();
        assert!(!authority.still_valid(&scope));
        assert!(authority.verify(&token).is_none());
    }
}
