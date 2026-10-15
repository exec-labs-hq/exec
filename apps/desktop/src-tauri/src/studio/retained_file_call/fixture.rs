//! Real accepted requests and correlated UUID files, without a mock native state.
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::sync::Semaphore;

use super::{dispatch_file_call, RetainedFileCall};
use crate::studio::{
    blobs::BlobExchange,
    deadline::Deadline,
    file_operations::{Kind, Operation, Registry},
    host::{errors, paths, Connection},
    state::Project,
};

pub(super) struct Fixture {
    pub(super) project: Arc<Project>,
    pub(super) connection: Arc<Connection>,
    pub(super) registry: Arc<Registry>,
    pub(super) blobs: Arc<BlobExchange>,
    pub(super) io: Arc<Semaphore>,
    pub(super) epoch: Arc<AtomicU64>,
    request: AtomicU64,
    root: PathBuf,
}
impl Fixture {
    pub(super) async fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("studio-file-dispatch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let launch=paths::Launch {program:paths::resolve().unwrap().program,directory:root.clone(),
            arguments:vec!["-e".into(),format!(r#"
const fs=require('node:fs'),crypto=require('node:crypto');
const held=[];let input='';
function reply(f,value){{process.stdout.write(JSON.stringify({{t:'res',id:f.id,ok:true,value}})+'\n');}}
process.stdout.write(JSON.stringify({{t:'ready',v:1,engine:'{}',pid:process.pid}})+'\n');
process.stdin.on('data',chunk=>{{input+=chunk;let end;
 while((end=input.indexOf('\n'))>=0){{const f=JSON.parse(input.slice(0,end));input=input.slice(end+1);
 if(f.t==='shutdown')process.exit(0);
 if(f.t!=='req')continue;
 fs.appendFileSync('attempts',f.op+'\n');
 if(f.op==='hold')held.push(f);
 else if(f.op==='release'){{for(const row of held.splice(0))reply(row,{{settled:true}});reply(f,{{}});}}
 else if(f.op==='file'){{const bytes=Buffer.from(JSON.stringify({{payload:'x'.repeat(4*1024*1024)}}));
 const file=crypto.randomUUID();fs.writeFileSync(file,bytes);
 reply(f,{{projectId:'cp_test',file,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}});}}
 else reply(f,{{ok:true}});
 }}
}});
setInterval(()=>{{}},1000);
"#, "1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c").into()]};
        let (connection, ready) = Connection::spawn(launch, 1, Arc::new(|_, _| {})).unwrap();
        tokio::time::timeout(Duration::from_secs(4), ready)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let project = crate::studio::test_project::project(root.clone(), 1);
        project
            .bind_client("client-a", 1, connection.clone())
            .unwrap();
        let io = Arc::new(Semaphore::new(16));
        Self {
            project,
            connection,
            registry: Registry::new(Arc::new(|_, _| {})),
            blobs: BlobExchange::new(io.clone()),
            io,
            epoch: Arc::new(AtomicU64::new(1)),
            request: AtomicU64::new(1),
            root,
        }
    }
    pub(super) fn operation(&self) -> Arc<Operation> {
        self.registry
            .start(
                self.project.id.clone(),
                Some("client-a".into()),
                &self.project.grant,
                Kind::Import,
                false,
            )
            .unwrap()
    }
    pub(super) async fn call(
        &self,
        operation: Arc<Operation>,
        op: &str,
        deadline: Deadline,
    ) -> Result<Value, exec_domain::reliability::ServiceError> {
        let retained = RetainedFileCall {
            project: self.project.clone(),
            connection: self.connection.clone(),
            operation: operation.clone(),
            blobs: self.blobs.clone(),
            io: self.io.clone(),
            deadline,
            request_id: self.request.fetch_add(1, Ordering::Relaxed),
        };
        let result = dispatch_file_call(retained, op, json!({}), || async {
            if self.epoch.load(Ordering::Acquire) != self.project.grant.local_epoch {
                return Err(errors::unavailable());
            }
            Ok(())
        })
        .await;
        operation.finish(result.clone());
        result
    }
    pub(super) fn attempts(&self) -> usize {
        std::fs::read_to_string(self.root.join("attempts"))
            .unwrap_or_default()
            .lines()
            .count()
    }
    pub(super) async fn until(&self, predicate: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(4);
        while !predicate() {
            assert!(Instant::now() < until, "actual work did not settle");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
    pub(super) async fn release(&self) {
        self.connection
            .call(
                self.request.fetch_add(1, Ordering::Relaxed),
                "release",
                json!({}),
                Duration::from_secs(2),
            )
            .await
            .unwrap();
    }
    pub(super) async fn close(&self) {
        self.connection.shutdown(Duration::from_millis(100)).await;
        assert!(self.connection.wait_for_exit(Duration::from_secs(4)).await);
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.connection.fail(errors::unavailable());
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
