//! Actual captured child and disk ownership for project event worker regressions.
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::Semaphore;

use super::{process_project_event, RetainedEvent};
use crate::studio::{
    blobs::BlobExchange,
    host::{errors, paths, Connection},
    state::Project,
};

pub(super) struct Fixture {
    pub(super) project: Arc<Project>,
    pub(super) connection: Arc<Connection>,
    pub(super) current: Arc<Mutex<Arc<Connection>>>,
    pub(super) blobs: Arc<BlobExchange>,
    io: Arc<Semaphore>,
    pub(super) published: Mutex<Vec<(String, Value)>>,
    pub(super) failures: AtomicUsize,
    root: PathBuf,
    received: tokio::sync::Mutex<tokio::sync::mpsc::Receiver<(u64, Value)>>,
    request: AtomicU64,
}

pub(super) async fn connection(generation: u64) -> Arc<Connection> {
    connection_with_events(generation, Arc::new(|_, _| {})).await
}

async fn connection_with_events(
    generation: u64,
    events: crate::studio::host::EventSink,
) -> Arc<Connection> {
    let launch=paths::Launch {program:paths::resolve().unwrap().program,directory:std::env::temp_dir(),
        arguments:vec!["-e".into(),format!(r#"
process.stdout.write(JSON.stringify({{t:'ready',v:1,engine:'{}',pid:process.pid}})+'\n');
let input='';
process.stdin.on('data',chunk=>{{
  input+=chunk;
  let end;
  while((end=input.indexOf('\n'))>=0){{
    const line=input.slice(0,end); input=input.slice(end+1);
    const frame=JSON.parse(line);
    if(frame.t==='shutdown') process.exit(0);
    if(frame.t==='req') {{
      process.stdout.write(JSON.stringify({{t:'evt',name:frame.args.name,data:frame.args.data}})+'\n');
      process.stdout.write(JSON.stringify({{t:'res',id:frame.id,ok:true,value:{{}}}})+'\n');
    }}
  }}
}});
setInterval(()=>{{}},1000);
"#, "1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c").into()]};
    let (connection, ready) = Connection::spawn(launch, generation, events).unwrap();
    tokio::time::timeout(Duration::from_secs(4), ready)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    connection
}

impl Fixture {
    pub(super) async fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("studio-event-worker-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let (sender, received) = tokio::sync::mpsc::channel(128);
        let connection = connection_with_events(
            1,
            Arc::new(move |generation, event| {
                let _ = sender.try_send((generation, event));
            }),
        )
        .await;
        let project = crate::studio::test_project::project(root.clone(), 1);
        project
            .bind_client("client-a", 1, connection.clone())
            .unwrap();
        let io = Arc::new(Semaphore::new(16));
        Self {
            project,
            connection: connection.clone(),
            current: Arc::new(Mutex::new(connection)),
            blobs: BlobExchange::new(io.clone()),
            io,
            published: Mutex::new(Vec::new()),
            failures: AtomicUsize::new(0),
            root,
            received: tokio::sync::Mutex::new(received),
            request: AtomicU64::new(1),
        }
    }

    pub(super) async fn event(&self, name: &str, data: Value) {
        self.connection
            .call(
                self.request.fetch_add(1, Ordering::Relaxed),
                "emit",
                json!({"name":name,"data":data}),
                Duration::from_secs(2),
            )
            .await
            .unwrap();
        let (generation, event) =
            tokio::time::timeout(Duration::from_secs(2), self.received.lock().await.recv())
                .await
                .unwrap()
                .unwrap();
        assert_eq!(generation, self.connection.generation);
        let name = event["name"].as_str().unwrap();
        let data = event["data"].clone();
        let current = || {
            Arc::ptr_eq(&self.current.lock().unwrap(), &self.connection)
                && self.project.generation.load(Ordering::Acquire) == self.connection.generation
        };
        let fail = || {
            if current() {
                self.failures.fetch_add(1, Ordering::AcqRel);
                self.connection.fail(errors::unavailable());
            }
        };
        let publish =
            |name: &str, data: Value| self.published.lock().unwrap().push((name.into(), data));
        process_project_event(
            RetainedEvent {
                project: self.project.clone(),
                connection: self.connection.clone(),
                generation: self.connection.generation,
                blobs: &self.blobs,
                io: self.io.clone(),
                current: &current,
                fail: &fail,
                publish: &publish,
            },
            name,
            data,
        )
        .await;
    }

    pub(super) fn marker(&self, data: Value) -> Value {
        let file = uuid::Uuid::new_v4().to_string();
        let bytes = serde_json::to_vec(&data).unwrap();
        std::fs::write(self.root.join(&file), &bytes).unwrap();
        json!({"projectId":self.project.id,"file":file,"bytes":bytes.len(),
            "sha256":crate::studio::exchange_marker::digest(&bytes)})
    }

    pub(super) async fn close(&self) {
        self.connection.shutdown(Duration::from_millis(100)).await;
        assert!(self.connection.wait_for_exit(Duration::from_secs(4)).await);
        let current = self.current.lock().unwrap().clone();
        if !Arc::ptr_eq(&current, &self.connection) {
            current.shutdown(Duration::from_millis(100)).await;
            assert!(current.wait_for_exit(Duration::from_secs(4)).await);
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.connection.fail(errors::unavailable());
        self.current
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .fail(errors::unavailable());
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

pub(super) struct ReadGate {
    reached: Option<tokio::sync::oneshot::Receiver<()>>,
    release: Option<std::sync::mpsc::Sender<()>>,
}

impl ReadGate {
    pub(super) fn hold(fixture: &Fixture) -> Self {
        let (reached, observed) = tokio::sync::oneshot::channel();
        let reached = Mutex::new(Some(reached));
        let (release, wait) = std::sync::mpsc::channel();
        let wait = Mutex::new(wait);
        let expected_project = fixture.project.clone();
        let expected_connection = fixture.connection.clone();
        *fixture.blobs.receive_hook.lock().unwrap() = Some(Arc::new(move |project, connection| {
            assert!(Arc::ptr_eq(project, &expected_project));
            assert!(Arc::ptr_eq(connection, &expected_connection));
            if let Some(reached) = reached.lock().unwrap().take() {
                let _ = reached.send(());
            }
            let _ = wait.lock().unwrap().recv_timeout(Duration::from_secs(5));
        }));
        Self {
            reached: Some(observed),
            release: Some(release),
        }
    }

    pub(super) async fn reached(&mut self) {
        tokio::time::timeout(Duration::from_secs(4), self.reached.take().unwrap())
            .await
            .unwrap()
            .unwrap();
    }

    pub(super) fn release(&mut self) {
        if let Some(release) = self.release.take() {
            let _ = release.send(());
        }
    }
}

impl Drop for ReadGate {
    fn drop(&mut self) {
        self.release();
    }
}
