//! Actual stdio acceptance, exact correlation and native stage ownership.
use std::fs;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tokio::sync::Semaphore;

use crate::studio::{
    authority::Grant,
    duplicate_stage::DuplicateStage,
    file_operations::{Kind, Operation, Registry},
    host::{errors, paths, Connection, RequestTicket},
};

pub(super) struct Fixture {
    pub(super) root: PathBuf,
    pub(super) grant: Grant,
    pub(super) connection: Arc<Connection>,
    pub(super) registry: Arc<Registry>,
    pub(super) io: Arc<Semaphore>,
    request: AtomicU64,
    program: PathBuf,
}

impl Fixture {
    pub(super) async fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("studio-duplicate-call-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let program = paths::resolve().unwrap().program;
        let script = r#"
const fs=require('node:fs'),readline=require('node:readline');
const held=new Map();
const reply=(id,value)=>process.stdout.write(JSON.stringify({t:'res',id,ok:true,value})+'\n');
fs.writeFileSync('pid',String(process.pid));
process.stdout.write(JSON.stringify({t:'ready',v:1,engine:'1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c',pid:process.pid})+'\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
 const f=JSON.parse(line);
 if(f.t==='shutdown')process.exit(0);
 if(f.t!=='req')return;
 if(f.op==='project.duplicate'){
  fs.writeFileSync(f.args.projectDir+'/canvas.json','accepted host snapshot');
  held.set(f.id,f);fs.appendFileSync('accepted',f.id+'\n');
 }else if(f.op==='release'){
  const row=held.get(f.args.id);if(row){held.delete(row.id);reply(row.id,{projectId:'cp_copy',slug:row.args.slug});}
  reply(f.id,{});
 }else if(f.op==='unmatched'){
  reply(f.args.id+100000,{projectId:'cp_copy',slug:'copy'});reply(f.id,{});
 }else if(f.op==='disconnect')fs.closeSync(1);
});
setInterval(()=>{},1000);
"#;
        let launch = paths::Launch {
            program: program.clone(),
            directory: root.clone(),
            arguments: vec!["-e".into(), script.into()],
        };
        let (connection, ready) = Connection::spawn(launch, 1, Arc::new(|_, _| {})).unwrap();
        tokio::time::timeout(Duration::from_secs(4), ready)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let grant = Grant {
            read_only: false,
            thread_id: "thread-test".into(),
            actor: "person:test".into(),
            local_epoch: 1,
            account_epoch: 1,
            worktree: root.clone(),
            roots: vec![root.to_string_lossy().into_owned()],
        };
        Self {
            root,
            grant,
            connection,
            registry: Registry::new(Arc::new(|_, _| {})),
            io: Arc::new(Semaphore::new(16)),
            request: AtomicU64::new(1),
            program,
        }
    }

    pub(super) fn operation(&self) -> Arc<Operation> {
        self.registry
            .start(
                "cp_source".into(),
                Some("client-test".into()),
                &self.grant,
                Kind::DuplicateCanvas,
                false,
            )
            .unwrap()
    }

    pub(super) fn duplicate(&self) -> (Arc<DuplicateStage>, Arc<Operation>, u64, RequestTicket) {
        let stage = Arc::new(DuplicateStage::create(&self.grant).unwrap());
        let operation = self.operation();
        let id = self.request.fetch_add(1, Ordering::Relaxed);
        let ticket = self.connection.request(id, "project.duplicate", json!({
            "projectId":"cp_source", "clientId":"client-test", "projectDir":stage.directory(),
            "slug":"copy", "title":"Copy", "stageLease":{"token":stage.token}
        }), Duration::from_millis(20)).unwrap();
        (stage, operation, id, ticket)
    }

    pub(super) async fn accepted(&self, id: u64) {
        self.until(|| {
            fs::read_to_string(self.root.join("accepted"))
                .unwrap_or_default()
                .lines()
                .any(|line| line == id.to_string())
        })
        .await;
    }

    pub(super) async fn control(&self, op: &str, id: u64) {
        self.connection
            .call(
                self.request.fetch_add(1, Ordering::Relaxed),
                op,
                json!({"id":id}),
                Duration::from_secs(2),
            )
            .await
            .unwrap();
    }

    pub(super) fn capacity_full(&self) -> bool {
        match self.registry.start(
            "cp_probe".into(),
            None,
            &self.grant,
            Kind::DuplicateCanvas,
            false,
        ) {
            Err(error) => error.code == "busy",
            Ok(operation) => {
                operation.finish(Ok(json!({})));
                false
            }
        }
    }

    pub(super) async fn until(&self, predicate: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(4);
        while !predicate() {
            assert!(
                Instant::now() < until,
                "actual duplicate work did not reach its boundary"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    pub(super) fn member(&self) -> Member {
        use std::os::unix::process::CommandExt;
        let pid: i32 = fs::read_to_string(self.root.join("pid"))
            .unwrap()
            .parse()
            .unwrap();
        let child = Command::new(&self.program)
            .args(["-e", "setInterval(()=>{},1000)"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(pid)
            .spawn()
            .unwrap();
        Member(Some(child))
    }

    pub(super) async fn close(&self) {
        self.connection.shutdown(Duration::from_millis(100)).await;
        assert!(self.connection.wait_for_exit(Duration::from_secs(4)).await);
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.connection.fail(errors::unavailable());
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// Copied from the real process tests: hold an exact unreaped child, never a numeric signal owner.
pub(super) struct Member(Option<Child>);
impl Member {
    pub(super) fn reap(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            child.wait().unwrap();
        }
    }
}
impl Drop for Member {
    fn drop(&mut self) {
        self.reap();
    }
}

pub(super) async fn denied_publish(
    _: Arc<DuplicateStage>,
    _: Value,
) -> Result<Value, ServiceError> {
    Err(errors::invalid())
}
