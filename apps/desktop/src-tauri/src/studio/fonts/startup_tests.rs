use super::*;
use crate::studio::host::paths::{self, Launch};
use std::time::Instant;
use tokio::task::JoinHandle;

type Prepared = Result<(Arc<Connection>, Arc<ScannedFonts>), ServiceError>;

pub(super) struct Fixture {
    pub(super) directory: PathBuf,
    pub(super) catalog: Arc<FontCatalog>,
    job: Arc<ScanJob>,
    pub(super) host: Arc<HostBridge>,
    events: Arc<Mutex<Vec<Value>>>,
}

impl Fixture {
    pub(super) fn held() -> Self {
        let directory =
            std::env::temp_dir().join(format!("exec-font-startup-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let directory = directory.canonicalize().unwrap();
        let catalog = FontCatalog::new(directory.join("fonts"));
        let job = Arc::new(ScanJob {
            result: Mutex::new(None),
            finished: Notify::new(),
        });
        assert!(catalog.scan_job.set(job.clone()).is_ok());
        let events = Arc::new(Mutex::new(Vec::new()));
        let observed = events.clone();
        let script = r#"
const fs=require('node:fs');
fs.writeFileSync('spawned',String(process.pid));
const ready=setInterval(()=>{
  if(!fs.existsSync('release-ready'))return;
  clearInterval(ready);
  process.stdout.write(JSON.stringify({t:'ready',v:1,
    engine:'1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c',pid:process.pid})+'\n');
},5);
let input='';
process.stdin.on('data',chunk=>{
  input+=chunk;
  let end;
  while((end=input.indexOf('\n'))>=0){
    const frame=JSON.parse(input.slice(0,end));input=input.slice(end+1);
    if(frame.t==='shutdown')process.exit(0);
    if(frame.t==='ping')process.stdout.write(JSON.stringify({t:'pong',n:frame.n})+'\n');
  }
});
setTimeout(()=>process.exit(0),7000);
"#;
        let host = HostBridge::new(
            Ok(Launch {
                program: paths::resolve().unwrap().program,
                arguments: vec!["-e".into(), script.into()],
                directory: directory.clone(),
            }),
            1,
            Arc::new(move |_, event| observed.lock().unwrap().push(event)),
        );
        Self {
            directory,
            catalog,
            job,
            host,
            events,
        }
    }

    fn start(&self, deadline: Deadline) -> JoinHandle<Prepared> {
        let catalog = self.catalog.clone();
        let host = self.host.clone();
        tokio::spawn(async move {
            catalog
                .prepare(
                    &host,
                    1,
                    deadline,
                    Arc::new(tokio::sync::Semaphore::new(1)),
                    &mut FontObservation::inert(),
                )
                .await
        })
    }

    pub(super) async fn spawned(&self) -> bool {
        tokio::time::timeout(Duration::from_secs(3), async {
            while !self.directory.join("spawned").exists() || self.host.capture_current().is_none()
            {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .is_ok()
    }

    pub(super) fn finish_scan(&self, result: Result<Arc<ScannedFonts>, ServiceError>) {
        *self.job.result.lock().unwrap() = Some(result.map(ScanResult::unobserved));
        self.job.finished.notify_waiters();
    }

    pub(super) fn release_host(&self) {
        std::fs::write(self.directory.join("release-ready"), b"").unwrap();
    }

    pub(super) async fn settle(&self) {
        self.release_host();
        self.host.fence(2, true);
        let captured = self.host.capture_current();
        self.host.shutdown(Duration::from_millis(200)).await;
        let settled = tokio::time::timeout(Duration::from_secs(4), self.host.wait_stopped()).await;
        assert!(
            settled.is_ok(),
            "cleanup must settle the exact physical startup owner"
        );
        assert!(captured.is_none_or(|child| child.has_exited()));
        std::fs::remove_dir_all(&self.directory).unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.host.fence(2, true);
        if let Some(child) = self.host.capture_current() {
            child.fail(errors::unavailable());
        }
    }
}

#[tokio::test]
async fn scan_failure_finishes_while_actual_host_readiness_is_held() {
    let fixture = Fixture::held();
    let mut caller = fixture.start(Deadline::command());
    let spawned = fixture.spawned().await;
    let captured = fixture.host.capture_current();
    fixture.finish_scan(Err(errors::invalid()));
    let result = tokio::time::timeout(Duration::from_millis(300), &mut caller).await;
    let failed_before_ready =
        matches!(result, Ok(Ok(Err(error))) if error.code == "invalid_arguments");
    if !caller.is_finished() {
        caller.abort();
        let _ = caller.await;
    }
    fixture.settle().await;
    assert!(spawned);
    assert!(captured.is_some_and(|child| child.has_exited()));
    assert!(
        failed_before_ready,
        "font preparation must run before the held host is ready"
    );
    assert_eq!(*fixture.catalog.installed.lock().await, None);
}

#[tokio::test]
async fn successful_preparation_reuses_actual_connection_and_existing_scan_owner() {
    let fixture = Fixture::held();
    let scanned = Arc::new(ScannedFonts {
        directory: fixture.directory.clone(),
        files: Vec::new(),
        families: json!([]),
    });
    fixture.finish_scan(Ok(scanned.clone()));
    fixture.release_host();
    let first = fixture.start(Deadline::command()).await;
    let second = fixture.start(Deadline::command()).await;
    fixture.settle().await;
    let (first, first_scan) = first.unwrap().unwrap();
    let (second, second_scan) = second.unwrap().unwrap();
    assert!(Arc::ptr_eq(&first, &second));
    assert!(Arc::ptr_eq(&first_scan, &scanned));
    assert!(Arc::ptr_eq(&first_scan, &second_scan));
    assert!(Arc::ptr_eq(
        &fixture.catalog.scan_job.get().unwrap(),
        &fixture.job
    ));
    assert_eq!(*fixture.catalog.installed.lock().await, None);
}

#[tokio::test]
async fn caller_abort_and_account_fence_do_not_retire_actual_startup_ownership() {
    let fixture = Fixture::held();
    let caller = fixture.start(Deadline::command());
    let spawned = fixture.spawned().await;
    let captured = fixture.host.capture_current();
    caller.abort();
    let canceled = caller.await.is_err_and(|error| error.is_cancelled());
    fixture.host.fence(2, false);
    let retained = fixture.host.capture_current().is_some();
    let pending_scan = fixture.job.result.lock().unwrap().is_none();
    fixture.finish_scan(Err(errors::invalid()));
    fixture.settle().await;
    assert!(spawned && canceled && retained && pending_scan);
    assert!(captured.is_some_and(|child| child.has_exited()));
    assert!(Arc::ptr_eq(
        &fixture.catalog.scan_job.get().unwrap(),
        &fixture.job
    ));
    assert!(!fixture
        .events
        .lock()
        .unwrap()
        .iter()
        .any(|event| { event.pointer("/data/state").and_then(Value::as_str) == Some("ready") }));
    assert_eq!(*fixture.catalog.installed.lock().await, None);
}

#[tokio::test]
async fn account_fence_refuses_late_success_from_both_preparations() {
    let fixture = Fixture::held();
    let caller = fixture.start(Deadline::command());
    let spawned = fixture.spawned().await;
    fixture.host.fence(2, false);
    fixture.finish_scan(Ok(Arc::new(ScannedFonts {
        directory: fixture.directory.clone(),
        files: Vec::new(),
        families: json!([]),
    })));
    fixture.release_host();
    let result = caller.await;
    fixture.settle().await;
    assert!(spawned);
    assert!(result
        .unwrap()
        .is_err_and(|error| error.code == "unavailable"));
    assert_eq!(*fixture.catalog.installed.lock().await, None);
    assert!(!fixture
        .events
        .lock()
        .unwrap()
        .iter()
        .any(|event| { event.pointer("/data/state").and_then(Value::as_str) == Some("ready") }));
}

#[tokio::test]
async fn both_preparations_keep_the_original_finite_deadline() {
    let fixture = Fixture::held();
    let caller = fixture.start(Deadline(Instant::now() + Duration::from_millis(500)));
    let result = caller.await;
    fixture.finish_scan(Err(errors::invalid()));
    fixture.settle().await;
    assert!(result.unwrap().is_err_and(|error| error.code == "timeout"));
    assert_eq!(*fixture.catalog.installed.lock().await, None);
}
