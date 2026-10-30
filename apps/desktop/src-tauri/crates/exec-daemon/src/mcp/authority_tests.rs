use super::*;
use exec_domain::store::mcp_capabilities::CapabilityGrant;

fn grant(orchestration: StoredAccess, deadline_at_ms: i64) -> CapabilityGrant {
    CapabilityGrant {
        run_id: None,
        orchestration,
        deadline_at_ms,
    }
}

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
fn a_conversation_that_is_no_agent_has_no_inbox() {
    let store = store_with_conversation();
    let authority = StoreAuthority::new(store.clone(), Arc::new(SystemClock));
    let scope = ConversationScope {
        user_id: "user-1".into(),
        thread_id: "thread-1".into(),
        conversation_id: "conversation-1".into(),
        run_id: None,
        orchestration: OrchestrationAccess::Member,
        capability_id: String::new(),
    };
    assert_eq!(
        authority.unread_messages(&scope),
        None,
        "no agent behind this conversation"
    );
}

#[test]
fn a_token_verifies_until_it_is_revoked() {
    let store = store_with_conversation();
    let clock = Arc::new(SystemClock);
    let now = clock.now_millis();
    let token = store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conv-1",
            &grant(StoredAccess::None, now + 60_000),
            now,
        )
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
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conv-1",
            &grant(StoredAccess::None, now + 60_000),
            now,
        )
        .unwrap();
    let socket = daemon.socket_path.clone();
    let channel = daemon.token.value().to_owned();
    let stop = Shutdown::new();
    let worker_stop = stop.clone();
    let worker = std::thread::spawn(move || crate::transport::local::serve(daemon, worker_stop));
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

#[test]
fn every_access_level_crosses_the_hub_boundary_and_back() {
    for access in StoredAccess::ALL {
        assert_eq!(stored_access(hub_access(*access)), *access);
    }
}

#[test]
fn a_session_sees_the_access_it_was_issued_and_loses_it_when_the_worker_finishes() {
    let store = store_with_conversation();
    let clock = Arc::new(SystemClock);
    let now = clock.now_millis();
    let token = store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conv-1",
            &grant(StoredAccess::Delegate, now + 60_000),
            now,
        )
        .unwrap();
    let authority = StoreAuthority::new(store.clone(), clock);

    let live = authority.verify(&token).expect("a valid token");
    assert_eq!(live.orchestration, OrchestrationAccess::Delegate);
    assert!(authority.still_valid(&live));

    store
        .downgrade_conversation_capability_to_readback("conv-1", now + 600_000)
        .unwrap();

    assert!(
        !authority.still_valid(&live),
        "the open session that saw delegate rights is cut off at once"
    );
    let readback = authority.verify(&token).expect("readback still verifies");
    assert_eq!(readback.orchestration, OrchestrationAccess::Readback);
    assert!(authority.still_valid(&readback));
}
