//! Live Studio `host.mjs` child fixture for cross-process Editor MCP integration tests.
use std::fs;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc,
};
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::ToolOutput;
use serde_json::{json, Value};

use super::super::host_call::{envelope, shape};
use super::super::identity::Authority;
use super::super::provider::strict_top_level;
use super::super::route::route;
use crate::studio::{
    host::{errors as host_errors, paths, Connection, EventSink},
    video::{
        helper_call::{CapturePageSpec, HeavyJobScope},
        job::registry::KeepAwakeBackend,
    },
};

pub(in crate::studio::mcp) struct NoopAwake;
impl KeepAwakeBackend for NoopAwake {
    fn set(&self, _active: bool) -> bool {
        true
    }
}

pub(in crate::studio::mcp) struct ReadyProject {
    pub(in crate::studio::mcp) project_id: String,
    pub(in crate::studio::mcp) project_dir: PathBuf,
    pub(in crate::studio::mcp) app_data: PathBuf,
    pub(in crate::studio::mcp) downloads: PathBuf,
    pub(in crate::studio::mcp) authority: Authority,
}

pub(in crate::studio::mcp) fn page_spec(html: &str) -> CapturePageSpec {
    CapturePageSpec {
        html: html.to_owned(),
        width: 640,
        height: 360,
        fps: 30,
        assets: Vec::new(),
        vendor_dir_override: None,
        needs_motion3d: false,
    }
}

pub(in crate::studio::mcp) fn job_scope<'a>(
    project_id: &'a str,
    run_id: &'a str,
) -> HeavyJobScope<'a> {
    HeavyJobScope {
        local_epoch: Some(1),
        project_id: Some(project_id),
        run_id: Some(run_id),
    }
}

pub(in crate::studio::mcp) struct LiveHostFixture {
    pub(in crate::studio::mcp) root: PathBuf,
    conn: Arc<Connection>,
    seq: AtomicU64,
    _heavy_slot: tokio::sync::OwnedSemaphorePermit,
}

impl LiveHostFixture {
    pub(in crate::studio::mcp) async fn spawn() -> Self {
        let heavy_slot = crate::studio::video::helper::acquire_heavy_test_slot().await;
        let raw = std::env::temp_dir().join(format!("exec-video-mcp-e2e-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&raw).unwrap();
        let root = raw.canonicalize().unwrap();
        let launch = paths::resolve().expect("staged Studio host.mjs must exist");
        let sink: EventSink = Arc::new(|_, _| {});
        let (conn, ready) = Connection::spawn(launch, 1, sink).unwrap();
        tokio::time::timeout(Duration::from_secs(6), ready)
            .await
            .expect("Studio host readiness timeout")
            .unwrap()
            .unwrap();
        let fonts = root.join("fonts");
        fs::create_dir_all(&fonts).unwrap();
        conn.call(
            1,
            "fonts.set",
            json!({"fontDir": fonts, "families": [], "files": []}),
            Duration::from_secs(15),
        )
        .await
        .unwrap();
        Self {
            root,
            conn,
            seq: AtomicU64::new(2),
            _heavy_slot: heavy_slot,
        }
    }

    pub(in crate::studio::mcp) async fn host_call(
        &self,
        op: &str,
        args: Value,
    ) -> Result<Value, ServiceError> {
        let id = self.seq.fetch_add(1, Ordering::Relaxed);
        self.conn.call(id, op, args, Duration::from_secs(20)).await
    }

    pub(in crate::studio::mcp) async fn mcp_host_roundtrip(
        &self,
        tool: &str,
        raw_args: Value,
        project_id: &str,
        authority: &Authority,
    ) -> ToolOutput {
        let checked = strict_top_level(tool, raw_args)
            .unwrap_or_else(|e| panic!("{tool} top-level rejected: {}", e.message));
        let plan = route(tool, &checked)
            .unwrap_or_else(|e| panic!("{tool} route rejected: {}", e.message));
        let (op, env) = envelope(&plan, project_id, authority);
        let reply = self
            .host_call(op, env)
            .await
            .unwrap_or_else(|e| panic!("{tool} host `{op}` failed: {} ({})", e.code, e.message));
        shape(&plan, reply).unwrap_or_else(|e| panic!("{tool} shape failed: {}", e.message))
    }

    /// Like `mcp_host_roundtrip`, but a refused call is returned as its message instead of panicking.
    pub(in crate::studio::mcp) async fn mcp_host_roundtrip_result(
        &self,
        tool: &str,
        raw_args: Value,
        project_id: &str,
        authority: &Authority,
    ) -> Result<ToolOutput, String> {
        let checked = strict_top_level(tool, raw_args).map_err(|e| e.message)?;
        let plan = route(tool, &checked).map_err(|e| e.message)?;
        let (op, env) = envelope(&plan, project_id, authority);
        let reply = self.host_call(op, env).await.map_err(|e| e.message)?;
        shape(&plan, reply).map_err(|e| e.message)
    }

    pub(in crate::studio::mcp) async fn open_ready_project(&self, run_id: &str) -> ReadyProject {
        let app_data = self.root.join("app-data");
        let downloads = self.root.join("Downloads");
        let project_dir = self.root.join("project");
        let wiring_dir = self.root.join("wiring");
        let blob_dir = self.root.join("blobs");
        for dir in [&app_data, &downloads, &project_dir, &wiring_dir, &blob_dir] {
            fs::create_dir_all(dir).unwrap();
        }
        let created = self
            .host_call(
                "project.create",
                json!({"projectDir": project_dir, "title": "Launch Reel"}),
            )
            .await
            .unwrap();
        let project_id = created["projectId"].as_str().unwrap().to_owned();
        self.host_call(
            "project.open",
            json!({
                "projectDir": project_dir,
                "wiringDir": wiring_dir,
                "blobDir": blob_dir,
                "clientId": "e2e-client",
                "actor": "person:e2e"
            }),
        )
        .await
        .unwrap();
        let actor = format!("agent:{run_id}");
        self.host_call(
            "run.begin",
            json!({"projectId": project_id, "runId": run_id, "actor": actor}),
        )
        .await
        .unwrap();
        let authority = Authority {
            thread_id: "thread-e2e".into(),
            worktree: self.root.clone(),
            roots: vec![self.root.to_string_lossy().into_owned()],
            actor,
            run_id: Some(run_id.into()),
            account_epoch: 1,
            expires_at_ms: None,
        };
        ReadyProject {
            project_id,
            project_dir,
            app_data,
            downloads,
            authority,
        }
    }
}

impl Drop for LiveHostFixture {
    fn drop(&mut self) {
        self.conn.fail(host_errors::unavailable());
        let until = Instant::now() + Duration::from_secs(4);
        while !self.conn.has_exited() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}
