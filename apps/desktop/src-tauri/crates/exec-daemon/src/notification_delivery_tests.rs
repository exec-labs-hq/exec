use super::*;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Mutex,
};
use std::thread;

/// Accepts helper connections on demand when `NativeNotificationClient` connects, matching
/// `exec-notify`'s `UnixListener` lifecycle so idle wait intervals never age an open socket.
struct PermissionHelper {
    status: Arc<AtomicUsize>,
    probes: Arc<AtomicUsize>,
    submissions: Arc<AtomicUsize>,
    workers: Arc<Mutex<Vec<thread::JoinHandle<()>>>>,
}

impl PermissionHelper {
    fn new(status: Arc<AtomicUsize>) -> Self {
        Self {
            status,
            probes: Arc::new(AtomicUsize::new(0)),
            submissions: Arc::new(AtomicUsize::new(0)),
            workers: Arc::new(Mutex::new(Vec::new())),
        }
    }

    fn client(&self) -> Arc<NativeNotificationClient> {
        let status = self.status.clone();
        let probes = self.probes.clone();
        let submissions = self.submissions.clone();
        let workers = self.workers.clone();
        Arc::new(NativeNotificationClient::with_test_connector(move || {
            let (client, server) = UnixStream::pair().unwrap();
            let status = status.clone();
            let probes = probes.clone();
            let submissions = submissions.clone();
            let handle = thread::spawn(move || {
                // macOS rejects this with EINVAL when the client already hung up (`ensure_running`).
                // That is not a failure: the read below then reports EOF and the worker ends.
                let _ = server.set_read_timeout(Some(std::time::Duration::from_secs(5)));
                let mut reader = BufReader::new(server);
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 {
                    return;
                }
                let frame: serde_json::Value = serde_json::from_str(&line).unwrap();
                let reply = if frame["request"] == "readiness" {
                    probes.fetch_add(1, Ordering::SeqCst);
                    assert_eq!(
                        frame,
                        serde_json::json!({"version":1,"request":"readiness"})
                    );
                    match status.load(Ordering::SeqCst) {
                        0 => b"{\"status\":\"pending\"}\n".as_slice(),
                        1 => b"{\"status\":\"ready\"}\n".as_slice(),
                        2 => b"{\"status\":\"denied\"}\n".as_slice(),
                        _ => b"{\"status\":true}\n".as_slice(),
                    }
                } else {
                    submissions.fetch_add(1, Ordering::SeqCst);
                    if status.load(Ordering::SeqCst) == 1 {
                        b"{\"status\":\"submitted\"}\n".as_slice()
                    } else {
                        b"{\"status\":\"unavailable\"}\n".as_slice()
                    }
                };
                reader.get_mut().write_all(reply).unwrap();
            });
            workers.lock().unwrap().push(handle);
            Ok(client)
        }))
    }

    fn probes(&self) -> usize {
        self.probes.load(Ordering::SeqCst)
    }

    fn submissions(&self) -> usize {
        self.submissions.load(Ordering::SeqCst)
    }

    fn join(&self) {
        let handles: Vec<_> = self.workers.lock().unwrap().drain(..).collect();
        for worker in handles {
            worker.join().unwrap();
        }
    }
}

fn saved_notice() -> Arc<Store> {
    let store = Arc::new(Store::open_in_memory().unwrap());
    store.lock_connection().unwrap().execute(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('notice-user','exec@example.test',1,1)", []
    ).unwrap();
    save_notice(&store, "permission-proof");
    store
}

fn save_notice(store: &Store, key: &str) {
    use exec_domain::store::notifications::NotificationWrite;
    let now = chrono::Utc::now().timestamp_millis();
    store
        .upsert_notification(
            "notice-user",
            &NotificationWrite {
                kind: "loops.run.blocked".into(),
                dedupe_key: key.into(),
                subject_kind: "run".into(),
                subject_id: "run".into(),
                group_key: None,
                project_id: None,
                reason_code: None,
                params: "{\"loopName\":\"Permission proof\",\"issue\":\"An answer is needed.\"}"
                    .into(),
                item_count: 1,
                occurred_at_ms: now,
            },
            now,
        )
        .unwrap();
}

#[tokio::test]
async fn fresh_install_pending_authorization_does_not_consume_the_saved_banner() {
    let (store, delivery, helper) = fixture(Arc::new(AtomicUsize::new(0)));
    let result = delivery.deliver(&store, "notice-user").await;
    helper.join();
    assert_eq!(
        consumed(&store),
        0,
        "pending macOS permission must not consume the durable banner"
    );
    assert_eq!(
        helper.submissions(),
        0,
        "pending is not an OS submission attempt"
    );
    assert_eq!(
        result,
        Ok(()),
        "permission pending is a normal deferred result"
    );
}

fn fixture(status: Arc<AtomicUsize>) -> (Arc<Store>, DaemonNotificationDelivery, PermissionHelper) {
    let store = saved_notice();
    let accounts = AccountAuthority::fixture(store.clone());
    accounts.attest_fixture(Some("notice-user"));
    let helper = PermissionHelper::new(status);
    let delivery = DaemonNotificationDelivery {
        client: Some(helper.client()),
        available: Arc::new(HelperReadiness::default()),
        accounts,
    };
    (store, delivery, helper)
}

fn consumed(store: &Store) -> i64 {
    store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM notifications WHERE delivered_at_ms IS NOT NULL",
            [],
            |row| row.get(0),
        )
        .unwrap()
}

#[tokio::test]
async fn pending_and_denied_observations_can_later_deliver_once_after_settings_change() {
    for initial in [0, 2] {
        let status = Arc::new(AtomicUsize::new(initial));
        let (store, delivery, helper) = fixture(status.clone());
        for _ in 0..10 {
            assert_eq!(delivery.deliver(&store, "notice-user").await, Ok(()));
            assert_eq!(consumed(&store), 0);
            assert_eq!(helper.submissions(), 0);
        }
        assert!(
            helper.probes() < 10,
            "deferred permission checks must stay spaced under bursty calls"
        );
        tokio::time::sleep(std::time::Duration::from_millis(1050)).await;
        assert_eq!(delivery.deliver(&store, "notice-user").await, Ok(()));
        assert_eq!(consumed(&store), 0);
        status.store(1, Ordering::SeqCst);
        tokio::time::sleep(std::time::Duration::from_millis(1050)).await;
        assert_eq!(delivery.deliver(&store, "notice-user").await, Ok(()));
        assert_eq!(consumed(&store), 1);
        assert_eq!(helper.submissions(), 1);
        assert!(helper.probes() >= 3);
        helper.join();
    }
}

#[tokio::test]
async fn a_previously_ready_helper_is_checked_again_before_the_next_banner_claim() {
    let status = Arc::new(AtomicUsize::new(1));
    let (store, delivery, helper) = fixture(status.clone());
    assert_eq!(delivery.deliver(&store, "notice-user").await, Ok(()));
    assert_eq!(consumed(&store), 1);
    status.store(2, Ordering::SeqCst);
    save_notice(&store, "second-notice");
    assert_eq!(delivery.deliver(&store, "notice-user").await, Ok(()));
    assert_eq!(
        consumed(&store),
        1,
        "denied permission leaves the second fact unclaimed"
    );
    assert_eq!(helper.submissions(), 1);
    helper.join();
}

#[tokio::test]
async fn malformed_permission_readiness_fails_closed_before_claim() {
    let (store, delivery, helper) = fixture(Arc::new(AtomicUsize::new(3)));
    assert_eq!(
        delivery.deliver(&store, "notice-user").await,
        Err("notification_helper_unavailable")
    );
    assert_eq!(consumed(&store), 0);
    assert_eq!(helper.submissions(), 0);
    helper.join();
}

#[test]
fn resolve_helper_bundle_uses_helpers_directory_only() {
    let dir = tempfile::tempdir().unwrap();
    let contents = dir.path().join("Exec.app/Contents");
    let exe = contents.join("MacOS/execd");
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    std::fs::create_dir_all(contents.join("Resources/exec-notify.app")).unwrap();
    assert_eq!(resolve_helper_bundle(&exe), None);

    let helpers_bundle = contents.join("Helpers/exec-notify.app");
    std::fs::create_dir_all(&helpers_bundle).unwrap();
    assert_eq!(
        resolve_helper_bundle(&exe).unwrap().canonicalize().unwrap(),
        helpers_bundle.canonicalize().unwrap()
    );
}
