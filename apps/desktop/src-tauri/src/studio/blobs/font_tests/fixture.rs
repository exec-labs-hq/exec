//! Real accepted Connection tickets; fixture host holds replies without reading manifests.
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::super::BlobExchange;
use crate::studio::{
    deadline::Deadline,
    fonts::ScannedFonts,
    host::{errors, paths, Connection},
    host_bridge::HostBridge,
    state::Project,
};
use serde_json::{json, Value};
use tokio::sync::Semaphore;

pub(super) struct Fixture {
    pub(super) root: PathBuf,
    pub(super) host: Arc<HostBridge>,
    pub(super) connection: Arc<Connection>,
    pub(super) project: Arc<Project>,
    pub(super) fonts: Arc<ScannedFonts>,
    pub(super) exchange: Arc<BlobExchange>,
    pub(super) io: Arc<Semaphore>,
    id: AtomicU64,
}
impl Fixture {
    pub(super) async fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("studio-font-exchange-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let font_dir = root.join("fonts");
        fs::create_dir(&font_dir).unwrap();
        let launch = paths::Launch { program: paths::resolve().unwrap().program,
            directory: root.clone(), arguments: vec!["-e".into(), format!(r#"
const fs=require('node:fs');const held=new Map();let input='';
function reply(id,value){{process.stdout.write(JSON.stringify({{t:'res',id,ok:true,value}})+'\n');}}
process.stdout.write(JSON.stringify({{t:'ready',v:1,engine:'{}',pid:process.pid}})+'\n');
process.stdin.on('data',chunk=>{{input+=chunk;let end;
 while((end=input.indexOf('\n'))>=0){{const f=JSON.parse(input.slice(0,end));input=input.slice(end+1);
 if(f.t==='shutdown')process.exit(0);
 if(f.t==='ping'){{process.stdout.write(JSON.stringify({{t:'pong',n:f.n}})+'\n');continue;}}
 if(f.t!=='req')continue;
 if(f.op==='release'){{const h=held.get(f.args.id);if(h){{held.delete(h.id);reply(h.id,{{}});}}reply(f.id,{{}});}}
 else if(f.op==='releaseAll'){{for(const h of held.values())reply(h.id,{{}});held.clear();reply(f.id,{{}});}}
 else{{fs.appendFileSync('accepted.ndjson',JSON.stringify(f)+'\n');held.set(f.id,f);}}
 }}
}});setInterval(()=>{{}},1000);
"#, "1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c").into()] };
        let host = HostBridge::new(Ok(launch), 1, Arc::new(|_, _| {}));
        let connection = host.ensure(1, Deadline::command()).await.unwrap();
        let project = crate::studio::test_project::project(root.clone(), connection.generation);
        let fonts = Arc::new(ScannedFonts {
            directory: font_dir,
            files: Vec::new(),
            families: json!([]),
        });
        let io = Arc::new(Semaphore::new(16));
        Self {
            root,
            host,
            connection,
            project,
            fonts,
            exchange: BlobExchange::new(io.clone()),
            io,
            id: AtomicU64::new(100),
        }
    }
    pub(super) fn font_manifest(&self) -> Value {
        // A schema-valid transport catalog above 4 MiB. No scanner or Wry authority claim.
        let family = "F".repeat(256);
        let styles = vec!["S".repeat(256), "T".repeat(256)];
        let families = vec![json!({"family":family,"styles":styles}); 6000];
        json!({"fontDir":self.fonts.directory,"families":families,"files":[]})
    }
    pub(super) async fn font(&self) -> u64 {
        let id = self.id.fetch_add(1, Ordering::Relaxed);
        let prepared = self
            .exchange
            .send_font_manifest(
                self.fonts.clone(),
                self.connection.clone(),
                id,
                self.font_manifest(),
                Deadline::command(),
                self.io.clone(),
            )
            .await
            .unwrap();
        drop(prepared.dispatch().unwrap());
        id
    }
    pub(super) async fn ordinary(&self) -> u64 {
        let id = self.id.fetch_add(1, Ordering::Relaxed);
        let prepared = self
            .exchange
            .send(
                self.project.clone(),
                self.connection.clone(),
                crate::studio::blobs::SendRequest {
                    request_id: id,
                    operation: "held",
                    value: json!({"payload":"x".repeat(4*1024*1024)}),
                },
                Deadline::command(),
                self.io.clone(),
            )
            .await
            .unwrap();
        drop(prepared.dispatch().unwrap());
        id
    }
    pub(super) fn frames(&self) -> Vec<Value> {
        fs::read_to_string(self.root.join("accepted.ndjson"))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
    pub(super) async fn until(&self, predicate: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(5);
        while !predicate() {
            assert!(Instant::now() < until, "real font exchange did not settle");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
    pub(super) async fn release(&self, id: u64) {
        self.connection
            .call(
                self.id.fetch_add(1, Ordering::Relaxed),
                "release",
                json!({"id":id}),
                Duration::from_secs(2),
            )
            .await
            .unwrap();
    }
    pub(super) async fn release_all(&self) {
        self.connection
            .call(
                self.id.fetch_add(1, Ordering::Relaxed),
                "releaseAll",
                json!({}),
                Duration::from_secs(2),
            )
            .await
            .unwrap();
        self.until(|| self.exchange.capacity.available_permits() == 16)
            .await;
    }
    pub(super) async fn close(&self) {
        self.host.fence(2, true);
        self.host.shutdown(Duration::from_millis(250)).await;
        tokio::time::timeout(Duration::from_secs(4), self.host.wait_stopped())
            .await
            .unwrap();
        assert!(self.connection.has_exited());
        self.until(|| self.exchange.capacity.available_permits() == 16)
            .await;
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.host.fence(2, true);
        self.connection.fail(errors::unavailable());
        let _ = fs::remove_dir_all(&self.root);
    }
}
