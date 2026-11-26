//! Owning tests for the FILE-EXCHANGE path of the private conflict plumbing, on the actual `BlobExchange`,
//! `PreparedCall`, `CallWaiter`, `Record`/`Phase` state machine and exchange_cleanup poller, with a real child
//! `node` host that answers busy-with-details. Declared in studio/mod.rs as `#[cfg(test)] mod conflict_exchange_tests;`.
//! A >4 MiB request forces the real physical exchange file; the host never reads it (it only answers), and native
//! cleanup must still remove exactly that inode and return every permit.
//! Ownership: the child and the whole temp tree belong to `host::test_child::Child` (RAII registered before spawn
//! and readiness; Drop retains the tree on an unconfirmed exit). `finish` awaits the physical exit. Every wait that
//! depends on the child or the poller is finitely bounded.
//! Classification: new-seam proofs plus Console CONTROLS (`wait()` result byte-identical). No historical RED claimed.
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::{
    authority::Grant,
    blobs::{BlobExchange, SendRequest},
    deadline::Deadline,
    host::{errors, test_child::Child, Connection, LeaseConflict, LeaseScope},
    state::Project,
};

const ENGINE: &str = "1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c";
const CASES: &str = r#"
 page:(id)=>fail(id,'busy',{holder:'agent:run-1',scope:{page:'0:1'}}),
 bad:(id)=>fail(id,'busy',{holder:'agent:run-1',scope:{page:'0:1'},path:'/etc'}),
 other:(id)=>fail(id,'not_found',{holder:'agent:run-1',scope:{page:'0:1'}}),
 ok:(id)=>ok(id,{fine:true}),
"#;
const BOUND: Duration = Duration::from_secs(10);

struct Lab {
    blobs: PathBuf,
    connection: Arc<Connection>,
    exchange: Arc<BlobExchange>,
    io: Arc<tokio::sync::Semaphore>,
    project: Arc<Project>,
    next: u64,
    // Declared last: dropped last, after every Arc above, and owns child + temp tree cleanup.
    child: Child,
}

async fn lab() -> Lab {
    let child = Child::new(ENGINE, CASES); // owner exists before anything can fail
    let root = child.root().canonicalize().unwrap();
    let (blobs, directory, wiring) = (root.join("blobs"), root.join("canvas"), root.join("wiring"));
    for path in [&blobs, &directory, &wiring] {
        fs::create_dir(path).unwrap();
    }
    let connection = child.start().await;
    let io = Arc::new(tokio::sync::Semaphore::new(16));
    let project = Arc::new(Project {
        id: "cp_conflict".into(),
        slug: "canvas".into(),
        root: crate::studio::files::Root::Saved,
        directory,
        wiring_dir: wiring,
        blob_dir: blobs.clone(),
        grant: Grant {
            read_only: false,
            thread_id: "thread-fixture".into(),
            actor: "person:test".into(),
            local_epoch: 1,
            account_epoch: 1,
            worktree: root.clone(),
            roots: vec![root.to_string_lossy().into_owned()],
        },
        generation: AtomicU64::new(1),
        clients: Mutex::new(Default::default()),
        saved_hashes: Mutex::new(Default::default()),
        media: Mutex::new(Default::default()),
        active_generations: AtomicUsize::new(0),
        timeline_write: Arc::new(tokio::sync::Semaphore::new(1)),
        runs: Mutex::new(Default::default()),
        touched: Mutex::new(Instant::now()),
        watcher: Mutex::new(None),
    });
    Lab {
        blobs,
        connection,
        exchange: BlobExchange::new(io.clone()),
        io,
        project,
        next: 1,
        child,
    }
}

impl Lab {
    /// A request above the 4 MiB frame limit, so it crosses the real physical exchange file.
    async fn prepare(&mut self, operation: &str) -> crate::studio::exchange_call::PreparedCall {
        let request_id = self.next;
        self.next += 1;
        let value: Value =
            json!({"projectId": self.project.id, "pad": "x".repeat(5 * 1024 * 1024)});
        let prepared = self
            .exchange
            .send(
                self.project.clone(),
                self.connection.clone(),
                SendRequest {
                    request_id,
                    operation,
                    value,
                },
                Deadline::command(),
                self.io.clone(),
            )
            .await
            .unwrap();
        assert!(
            prepared.file.is_some(),
            "the request must cross the file boundary"
        );
        prepared
    }

    /// Bounded detailed wait: the CallWaiter carries its own 30 s cap, so the test adds a tighter one.
    async fn detailed(
        &mut self,
        operation: &str,
    ) -> Result<Value, crate::studio::host::CallFailure> {
        let waiter = self.prepare(operation).await.dispatch().unwrap();
        tokio::time::timeout(BOUND, waiter.wait_detailed())
            .await
            .expect("the call settled within the bound")
    }

    /// Exact owner release: file inode removed, record dropped, both permit pools full again (5 s bound).
    async fn assert_released(&self) {
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            let files = fs::read_dir(&self.blobs).unwrap().count();
            let records = self.exchange.records.lock().unwrap().len();
            if files == 0
                && records == 0
                && self.io.available_permits() == 16
                && self.exchange.capacity.available_permits() == 16
            {
                return;
            }
            assert!(
                Instant::now() < until,
                "owners not released: files={files} records={records}"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    async fn finish(self) {
        self.child.finish(&self.connection).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_exchange_busy_carries_its_conflict_through_wait_detailed_and_releases_every_owner()
{
    let mut lab = lab().await;
    let failure = lab.detailed("page").await.unwrap_err();
    assert_eq!(failure.error, errors::busy());
    assert_eq!(
        failure.conflict,
        Some(Box::new(LeaseConflict {
            holder: "agent:run-1".into(),
            scope: LeaseScope::Page("0:1".into())
        }))
    );
    lab.assert_released().await;
    lab.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ordinary_wait_on_the_file_path_returns_the_unchanged_console_error() {
    let mut lab = lab().await;
    let waiter = lab.prepare("page").await.dispatch().unwrap();
    let console = tokio::time::timeout(BOUND, waiter.wait())
        .await
        .expect("bounded")
        .unwrap_err();
    assert_eq!(console, errors::busy());
    let wire = serde_json::to_string(&console).unwrap();
    assert!(
        !wire.contains("holder")
            && !wire.contains("agent:run-1")
            && !wire.contains("raw host text"),
        "{wire}"
    );
    lab.assert_released().await;
    lab.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn invalid_and_non_busy_details_on_the_file_path_are_discarded_and_success_is_untouched() {
    let mut lab = lab().await;
    let bad = lab.detailed("bad").await.unwrap_err();
    assert_eq!((bad.error.code.as_str(), bad.conflict), ("busy", None));
    lab.assert_released().await;
    let other = lab.detailed("other").await.unwrap_err();
    assert_eq!(
        (other.error.code.as_str(), other.conflict),
        ("not_found", None)
    );
    lab.assert_released().await;
    assert_eq!(lab.detailed("ok").await.unwrap(), json!({"fine": true}));
    lab.assert_released().await;
    lab.finish().await;
}
