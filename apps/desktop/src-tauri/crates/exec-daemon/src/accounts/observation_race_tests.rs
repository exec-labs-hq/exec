//! An old account read must never revoke a capability admitted by a newer read.
use super::{
    persisted::{PersistedAccount, RecordStore},
    AccountAuthority, Record,
};
use exec_domain::auth_session::{AccountError, AuthSessionPort};
use exec_domain::store::mcp_capabilities::CapabilityGrant;
use exec_domain::store::Store;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

struct PausedMissingRead {
    record: Mutex<Option<Record>>,
    first: AtomicBool,
    captured: SyncSender<()>,
    resume: Mutex<Receiver<()>>,
}

impl RecordStore for PausedMissingRead {
    fn read(&self) -> Result<Option<Record>, AccountError> {
        let value = self.record.lock().unwrap().clone();
        if !self.first.swap(true, Ordering::SeqCst) {
            self.captured.send(()).unwrap();
            self.resume
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(5))
                .expect("the paused read must always be released");
        }
        Ok(value)
    }

    fn write(&self, record: &Record) -> Result<(), AccountError> {
        *self.record.lock().unwrap() = Some(record.clone());
        Ok(())
    }
}

fn seed(store: &Store) {
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
           VALUES('conv-1','thread-1','user-1','One','codex',1,1);"
    ).unwrap();
}

#[test]
fn a_stale_missing_account_read_cannot_revoke_a_newly_admitted_capability() {
    let root = tempfile::Builder::new()
        .prefix("account-race-")
        .tempdir_in(std::env::temp_dir().canonicalize().unwrap())
        .unwrap();
    // An epoch can exist before the corresponding account record is published.
    super::fence::write(root.path(), 1).unwrap();
    let (captured, old_read_captured) = mpsc::sync_channel(1);
    let (resume, resume_old_read) = mpsc::sync_channel(1);
    let records = Arc::new(PausedMissingRead {
        record: Mutex::new(None),
        first: AtomicBool::new(false),
        captured,
        resume: Mutex::new(resume_old_read),
    });
    let source = PersistedAccount::with_store(root.path(), records);
    let store = Arc::new(Store::open_in_memory().unwrap());
    seed(&store);
    let authority = AccountAuthority::with_source(source.clone(), store.clone());
    let old = authority.clone();
    let old_reader = thread::spawn(move || old.current_account());
    let captured = old_read_captured.recv_timeout(Duration::from_secs(2));
    if captured.is_err() {
        let _ = resume.send(());
        old_reader.join().unwrap().unwrap();
        panic!("the old read did not capture the absent record");
    }
    source.publish(Some("user-1")).unwrap();
    let new = authority.clone();
    let (admitted, new_admitted) = mpsc::sync_channel(1);
    let new_reader = thread::spawn(move || {
        let lease = new.require("user-1").unwrap();
        let at = lease.epoch as i64;
        let token = new
            .store
            .issue_conversation_capability(
                "user-1",
                "thread-1",
                "conv-1",
                &CapabilityGrant {
                    run_id: None,
                    orchestration: exec_domain::orchestration::types::OrchestrationAccess::None,
                    deadline_at_ms: at + 60_000,
                },
                at,
            )
            .unwrap();
        admitted.send((token, at)).unwrap();
    });
    // On the buggy implementation the newer read can admit a token while the
    // older result is still paused. With serialized observations it waits here.
    let early = new_admitted.recv_timeout(Duration::from_secs(1));
    resume.send(()).unwrap();
    let (token, at) =
        early.unwrap_or_else(|_| new_admitted.recv_timeout(Duration::from_secs(2)).unwrap());
    assert_eq!(old_reader.join().unwrap(), Ok(None));
    new_reader.join().unwrap();
    assert!(
        store
            .verify_conversation_capability(&token, at)
            .unwrap()
            .is_some(),
        "an older absent-account observation revoked a newer admitted capability"
    );
}
