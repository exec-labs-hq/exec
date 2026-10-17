use super::*;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

fn permission_helper(
    connections: usize,
    status: Arc<AtomicUsize>,
    submissions: Arc<AtomicUsize>,
) -> (Vec<UnixStream>, Vec<thread::JoinHandle<()>>) {
    let mut clients = Vec::new();
    let mut workers = Vec::new();
    for _ in 0..connections {
        let (client, server) = UnixStream::pair().unwrap();
        clients.push(client);
        let submissions = submissions.clone();
        let status = status.clone();
        workers.push(thread::spawn(move || {
            // macOS rejects this with EINVAL when the client already hung up. That is not a
            // failure: the read below then reports EOF and the worker ends.
            let _ = server.set_read_timeout(Some(std::time::Duration::from_secs(2)));
            let mut reader = BufReader::new(server);
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap() == 0 {
                return;
            }
            let frame: serde_json::Value = serde_json::from_str(&line).unwrap();
            let reply = if frame["request"] == "readiness" {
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
        }));
    }
    (clients, workers)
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
            "",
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
    let store = saved_notice();
    let accounts = AccountAuthority::fixture(store.clone());
    accounts.attest_fixture(Some("notice-user"));
    let submissions = Arc::new(AtomicUsize::new(0));
    let (connections, workers) =
        permission_helper(2, Arc::new(AtomicUsize::new(0)), submissions.clone());
    let delivery = DaemonNotificationDelivery {
        client: Some(Arc::new(NativeNotificationClient::with_test_connections(
            connections,
        ))),
        available: Arc::new(HelperReadiness::default()),
        accounts,
    };
    let result = delivery.deliver(&store, "notice-user").await;
    for worker in workers {
        worker.join().unwrap();
    }
    let consumed: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM notifications WHERE delivered_at_ms IS NOT NULL",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        consumed, 0,
        "pending macOS permission must not consume the durable banner"
    );
    assert_eq!(
        submissions.load(Ordering::SeqCst),
        0,
        "pending is not an OS submission attempt"
    );
    assert_eq!(
        result,
        Ok(()),
        "permission pending is a normal deferred result"
    );
}

fn fixture(
    status: Arc<AtomicUsize>,
    connections: usize,
) -> (
    Arc<Store>,
    DaemonNotificationDelivery,
    Arc<AtomicUsize>,
    Vec<thread::JoinHandle<()>>,
) {
    let store = saved_notice();
    let accounts = AccountAuthority::fixture(store.clone());
    accounts.attest_fixture(Some("notice-user"));
    let submissions = Arc::new(AtomicUsize::new(0));
    let (connections, workers) = permission_helper(connections, status, submissions.clone());
    let delivery = DaemonNotificationDelivery {
        client: Some(Arc::new(NativeNotificationClient::with_test_connections(
            connections,
        ))),
        available: Arc::new(HelperReadiness::default()),
        accounts,
    };
    (store, delivery, submissions, workers)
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
        let (store, delivery, submissions, workers) = fixture(status.clone(), 4);
        for _ in 0..10 {
            assert_eq!(delivery.deliver(&store, "notice-user").await, Ok(()));
            assert_eq!(consumed(&store), 0);
            assert_eq!(submissions.load(Ordering::SeqCst), 0);
        }
        status.store(1, Ordering::SeqCst);
        tokio::time::sleep(std::time::Duration::from_millis(1050)).await;
        assert_eq!(delivery.deliver(&store, "notice-user").await, Ok(()));
        assert_eq!(consumed(&store), 1);
        assert_eq!(submissions.load(Ordering::SeqCst), 1);
        for worker in workers {
            worker.join().unwrap();
        }
    }
}

#[tokio::test]
async fn a_previously_ready_helper_is_checked_again_before_the_next_banner_claim() {
    let status = Arc::new(AtomicUsize::new(1));
    let (store, delivery, submissions, workers) = fixture(status.clone(), 4);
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
    assert_eq!(submissions.load(Ordering::SeqCst), 1);
    for worker in workers {
        worker.join().unwrap();
    }
}

#[tokio::test]
async fn malformed_permission_readiness_fails_closed_before_claim() {
    let (store, delivery, submissions, workers) = fixture(Arc::new(AtomicUsize::new(3)), 2);
    assert_eq!(
        delivery.deliver(&store, "notice-user").await,
        Err("notification_helper_unavailable")
    );
    assert_eq!(consumed(&store), 0);
    assert_eq!(submissions.load(Ordering::SeqCst), 0);
    for worker in workers {
        worker.join().unwrap();
    }
}
