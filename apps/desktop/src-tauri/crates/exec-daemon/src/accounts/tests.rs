use super::{
    persisted::{MemoryRecords, PersistedAccount, RecordStore},
    AccountAuthority, Record,
};
use exec_domain::auth_session::{AccountError, AuthSessionPort};
use exec_domain::store::Store;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct CountingRecords {
    record: Mutex<Option<Record>>,
    reads: AtomicUsize,
}

impl RecordStore for CountingRecords {
    fn read(&self) -> Result<Option<Record>, AccountError> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        self.record
            .lock()
            .map(|value| value.clone())
            .map_err(|_| AccountError::Unavailable)
    }

    fn write(&self, record: &Record) -> Result<(), AccountError> {
        *self.record.lock().map_err(|_| AccountError::Unavailable)? = Some(record.clone());
        Ok(())
    }
}

#[test]
fn an_account_switch_reads_the_secure_record_once_before_publication() {
    let root = tempfile::Builder::new()
        .prefix("account-reads-")
        .tempdir_in(std::env::temp_dir().canonicalize().unwrap())
        .unwrap();
    let records = Arc::new(CountingRecords::default());
    let source = PersistedAccount::with_store(root.path(), records.clone());
    source.publish(Some("user-1")).unwrap();
    records.reads.store(0, Ordering::SeqCst);

    source.publish(Some("user-2")).unwrap();
    assert_eq!(records.reads.load(Ordering::SeqCst), 1);
}

fn fixture() -> (
    tempfile::TempDir,
    Arc<MemoryRecords>,
    Arc<PersistedAccount>,
    Arc<AccountAuthority>,
) {
    let root = tempfile::Builder::new()
        .prefix("authority-")
        .tempdir_in(std::env::temp_dir().canonicalize().unwrap())
        .unwrap();
    let records = Arc::new(MemoryRecords::default());
    let source = PersistedAccount::with_store(root.path(), records.clone());
    let authority =
        AccountAuthority::with_source(source.clone(), Arc::new(Store::open_in_memory().unwrap()));
    (root, records, source, authority)
}

#[test]
fn a_daemon_restart_retains_native_account_without_a_console() {
    let (root, records, source, first) = fixture();
    source.publish(Some("user-1")).unwrap();
    let lease = first.require("user-1").unwrap();
    let restarted = AccountAuthority::with_source(
        PersistedAccount::with_store(root.path(), records),
        first.store.clone(),
    );
    assert_eq!(restarted.require("user-1"), Ok(lease));
}

#[test]
fn a_channel_cannot_publish_an_arbitrary_account() {
    let (_root, _records, source, authority) = fixture();
    source.publish(Some("user-1")).unwrap();
    assert_eq!(
        authority.observe_session(Some("user-2")),
        Err(AccountError::Changed)
    );
    assert_eq!(authority.require("user-1").unwrap().user_id, "user-1");
}

#[test]
fn sign_out_and_account_switch_invalidate_old_effect_leases() {
    let (_root, _records, source, authority) = fixture();
    source.publish(Some("user-1")).unwrap();
    let lease = authority.require("user-1").unwrap();
    source.publish(None).unwrap();
    assert_eq!(authority.validate(&lease), Err(AccountError::SignedOut));
    source.publish(Some("user-2")).unwrap();
    assert_eq!(authority.validate(&lease), Err(AccountError::Changed));
    assert!(authority.require("user-2").unwrap().epoch > lease.epoch);
}

#[test]
fn a_failed_sign_out_write_cannot_restore_old_authority_after_restart() {
    let (root, records, source, authority) = fixture();
    source.publish(Some("user-1")).unwrap();
    authority.require("user-1").unwrap();
    records.locked.store(true, Ordering::SeqCst);
    assert_eq!(source.publish(None), Err(AccountError::Unavailable));
    assert!(!authority.permits("user-1"));
    records.locked.store(false, Ordering::SeqCst);
    let restarted = AccountAuthority::with_source(
        PersistedAccount::with_store(root.path(), records),
        authority.store.clone(),
    );
    assert_eq!(restarted.require("user-1"), Err(AccountError::Changed));
}

#[test]
fn missing_or_locked_secure_store_admits_nothing() {
    let (_root, records, source, authority) = fixture();
    assert!(!authority.permits("user-1"));
    source.publish(Some("user-1")).unwrap();
    records.locked.store(true, Ordering::SeqCst);
    assert_eq!(authority.require("user-1"), Err(AccountError::Unavailable));
}

#[test]
fn credential_refresh_does_not_change_the_account_epoch() {
    let (_root, _records, source, authority) = fixture();
    source.publish(Some("user-1")).unwrap();
    let lease = authority.require("user-1").unwrap();
    source.publish(Some("user-1")).unwrap();
    assert_eq!(authority.require("user-1"), Ok(lease));
}

#[test]
fn a_sign_out_relogin_does_not_revalidate_an_old_effect_lease() {
    let (_root, _records, source, authority) = fixture();
    source.publish(Some("user-1")).unwrap();
    let lease = authority.require("user-1").unwrap();
    source.publish(None).unwrap();
    source.publish(Some("user-1")).unwrap();
    assert_eq!(authority.validate(&lease), Err(AccountError::Changed));
}

#[test]
fn a_secure_record_never_contains_a_bearer_or_channel_secret() {
    let (_root, records, source, _authority) = fixture();
    source.publish(Some("user-1")).unwrap();
    let json = serde_json::to_value(records.record.lock().unwrap().as_ref().unwrap()).unwrap();
    let object = json.as_object().unwrap();
    assert_eq!(object.len(), 3);
    assert_eq!(object["user_id"], "user-1");
    assert!(object.contains_key("version") && object.contains_key("epoch"));
}

fn seed_live(authority: &AccountAuthority, at: i64) -> String {
    authority.store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
           VALUES('conv-1','thread-1','user-1','One','codex',1,1);"
    ).unwrap();
    authority.store.lock_connection().unwrap().execute(
        "INSERT INTO agent_start_requests(idempotency_key,user_id,repository_id,spec_json,spec_sha256,
         thread_id,conversation_id,state,deadline_at_ms,tags,created_at_ms,updated_at_ms)
         VALUES('start','user-1','repo-1','{}',?1,'thread-1','conv-1','session_created',?2,'{}',?3,?3)",
        ("a".repeat(64), at+60_000, at)
    ).unwrap();
    authority
        .store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conv-1",
            &exec_domain::store::mcp_capabilities::CapabilityGrant {
                run_id: None,
                orchestration: exec_domain::orchestration::types::OrchestrationAccess::None,
                deadline_at_ms: at + 60_000,
            },
            at,
        )
        .unwrap()
}

#[test]
fn missed_sign_out_relogin_is_fenced_even_after_a_daemon_restart() {
    let (root, records, source, first) = fixture();
    source.publish(Some("user-1")).unwrap();
    let lease = first.require("user-1").unwrap();
    let at = lease.epoch as i64;
    let token = seed_live(&first, at);
    assert!(first
        .store
        .verify_conversation_capability(&token, at)
        .unwrap()
        .is_some());
    // No daemon reads the intervening signed-out state.
    source.publish(None).unwrap();
    source.publish(Some("user-1")).unwrap();
    let restarted = AccountAuthority::with_source(
        PersistedAccount::with_store(root.path(), records),
        first.store.clone(),
    );
    restarted.require("user-1").unwrap();
    assert!(first
        .store
        .verify_conversation_capability(&token, at)
        .unwrap()
        .is_none());
    let request = first.store.start_request("start").unwrap().unwrap();
    assert!(request.stop_requested_at_ms.is_some());
    assert_eq!(request.lease_epoch, 1);
    assert!(
        request.closed_at_ms.is_none(),
        "the stop worker still owns closing a live session"
    );
}

#[test]
fn private_epoch_symlinks_and_widened_permissions_fail_closed() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let (root, _records, source, authority) = fixture();
    source.publish(Some("user-1")).unwrap();
    std::fs::set_permissions(
        root.path().join("active-account.epoch"),
        std::fs::Permissions::from_mode(0o644),
    )
    .unwrap();
    assert!(!authority.permits("user-1"));
    let external = root.path().join("other");
    std::fs::write(&external, "1").unwrap();
    std::fs::remove_file(root.path().join("active-account.epoch")).unwrap();
    symlink(&external, root.path().join("active-account.epoch")).unwrap();
    assert!(!authority.permits("user-1"));
}

#[test]
fn transient_account_read_failure_denies_effects_without_stopping_live_sessions() {
    let (_root, records, source, authority) = fixture();
    source.publish(Some("user-1")).unwrap();
    let lease = authority.require("user-1").unwrap();
    let at = lease.epoch as i64;
    let token = seed_live(&authority, at);
    let before = authority.store.start_request("start").unwrap().unwrap();
    records.locked.store(true, Ordering::SeqCst);

    for _ in 0..3 {
        assert_eq!(authority.current_account(), Err(AccountError::Unavailable));
        assert_eq!(authority.require("user-1"), Err(AccountError::Unavailable));
        assert_eq!(authority.validate(&lease), Err(AccountError::Unavailable));
        assert!(!authority.permits("user-1"));
        assert!(
            authority
                .store
                .verify_conversation_capability(&token, at)
                .unwrap()
                .is_some(),
            "read uncertainty must not revoke an existing capability"
        );
        let request = authority.store.start_request("start").unwrap().unwrap();
        assert_eq!(request.stop_requested_at_ms, before.stop_requested_at_ms);
        assert_eq!(request.lease_epoch, before.lease_epoch);
        assert_eq!(request.state, before.state);
        assert_eq!(request.closed_at_ms, before.closed_at_ms);
    }

    records.locked.store(false, Ordering::SeqCst);
    assert_eq!(authority.require("user-1"), Ok(lease.clone()));
    assert_eq!(authority.validate(&lease), Ok(()));
    assert!(authority
        .store
        .verify_conversation_capability(&token, at)
        .unwrap()
        .is_some());
    let recovered = authority.store.start_request("start").unwrap().unwrap();
    assert_eq!(recovered.stop_requested_at_ms, before.stop_requested_at_ms);
    assert_eq!(recovered.lease_epoch, before.lease_epoch);
    assert_eq!(recovered.state, before.state);
    assert_eq!(recovered.closed_at_ms, before.closed_at_ms);
}

#[test]
fn a_verified_signed_out_read_still_revokes_and_stops_live_sessions() {
    let (_root, _records, source, authority) = fixture();
    source.publish(Some("user-1")).unwrap();
    let lease = authority.require("user-1").unwrap();
    let at = lease.epoch as i64;
    let token = seed_live(&authority, at);

    source.publish(None).unwrap();
    assert_eq!(authority.current_account(), Ok(None));
    assert_eq!(authority.validate(&lease), Err(AccountError::SignedOut));
    assert!(authority
        .store
        .verify_conversation_capability(&token, at)
        .unwrap()
        .is_none());
    let request = authority.store.start_request("start").unwrap().unwrap();
    assert!(request.stop_requested_at_ms.is_some());
    assert_eq!(request.lease_epoch, 1);
    assert!(
        request.closed_at_ms.is_none(),
        "the stop lane owns native cleanup"
    );
}
