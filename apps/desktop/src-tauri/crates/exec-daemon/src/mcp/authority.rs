//! The hub's authority over conversation capabilities, answered from the Store.

use std::sync::Arc;

use exec_domain::auth_session::AuthSessionPort;
use exec_domain::store::mcp_capabilities::ConversationScope as StoredScope;
use exec_domain::store::Store;
use exec_domain::Clock;
use exec_domain::SystemClock;
use exec_mcp_hub::{CapabilityAuthority, ConversationScope};

pub(crate) struct StoreAuthority {
    store: Arc<Store>,
    clock: Arc<SystemClock>,
    accounts: Arc<crate::accounts::AccountAuthority>,
}

impl StoreAuthority {
    pub(crate) fn with_accounts(
        store: Arc<Store>,
        clock: Arc<SystemClock>,
        accounts: Arc<crate::accounts::AccountAuthority>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            clock,
            accounts,
        })
    }

    #[cfg(test)]
    pub(crate) fn new(store: Arc<Store>, clock: Arc<SystemClock>) -> Arc<Self> {
        let accounts = crate::accounts::AccountAuthority::fixture(store.clone());
        let user: Option<String> = store.lock_connection().ok().and_then(|connection| {
            connection
                .query_row("SELECT id FROM users LIMIT 1", [], |row| row.get(0))
                .ok()
        });
        accounts.attest_fixture(user.as_deref());
        Self::with_accounts(store, clock, accounts)
    }
}

impl CapabilityAuthority for StoreAuthority {
    fn verify(&self, token: &str) -> Option<ConversationScope> {
        let stored = self
            .store
            .verify_conversation_capability(token, self.clock.now_millis())
            .ok()??;
        self.accounts.require(&stored.user_id).ok()?;
        Some(ConversationScope {
            user_id: stored.user_id,
            thread_id: stored.thread_id,
            conversation_id: stored.conversation_id,
            run_id: stored.run_id,
            capability_id: stored.capability_id,
        })
    }

    fn still_valid(&self, scope: &ConversationScope) -> bool {
        self.accounts.permits(&scope.user_id)
            && self.store.conversation_capability_valid(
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
    #[test]
    fn signing_out_revokes_loop_conversation_capabilities_through_the_socket() {
        use crate::client::connect;
        use crate::supervise::Shutdown;
        use crate::wire::WirePrincipal;
        use std::time::{Duration, Instant};
        let root = tempfile::Builder::new()
            .prefix("acct-")
            .tempdir_in("/tmp")
            .unwrap();
        let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
        let store = daemon.services.store.clone();
        store.lock_connection().unwrap().execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
               VALUES('conv-1','thread-1','user-1','One','codex',1,1);"
        ).unwrap();
        let now = chrono::Utc::now().timestamp_millis();
        let capability = store
            .issue_conversation_capability("user-1", "thread-1", "conv-1", None, now + 60_000, now)
            .unwrap();
        let socket = daemon.socket_path.clone();
        let channel = daemon.token.value().to_owned();
        let stop = Shutdown::new();
        let worker_stop = stop.clone();
        let worker =
            std::thread::spawn(move || crate::transport::local::serve(daemon, worker_stop));
        let deadline = Instant::now() + Duration::from_secs(3);
        while !socket.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        if worker.is_finished() {
            panic!("listener ended before connect: {:?}", worker.join());
        }
        let client = connect(
            &socket,
            &channel,
            WirePrincipal {
                user_id: "user-1".into(),
                user: None,
                organization_id: None,
                organization_role: None,
            },
        )
        .unwrap();
        assert!(
            store
                .verify_conversation_capability(&capability, now)
                .unwrap()
                .is_some(),
            "capability is live before sign-out"
        );
        client.update_session(1, None).unwrap();
        let deadline = Instant::now() + Duration::from_secs(1);
        while Instant::now() < deadline
            && store
                .verify_conversation_capability(&capability, now)
                .unwrap()
                .is_some()
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        let valid = store
            .verify_conversation_capability(&capability, now)
            .unwrap()
            .is_some();
        client.close();
        stop.request();
        worker.join().unwrap().unwrap();
        assert!(
            !valid,
            "sign-out must revoke an existing conversation capability"
        );
    }
}
