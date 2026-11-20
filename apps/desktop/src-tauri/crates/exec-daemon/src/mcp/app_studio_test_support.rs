//! Shared real-boundary fixture for the Canvas authorization tests (a child of `studio_tests`).
use std::fs;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use exec_domain::VerifiedPrincipal;
use exec_mcp_hub::{CapabilityAuthority, Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor};
use serde_json::{json, Value};

use super::super::hint_sessions::{Session, Started};
use super::super::{AppChannel, AppTools};
use crate::capabilities::SessionControl;
use crate::dispatch::RequestContext;
use crate::wire::{ServerTransportFrame, WireShellEffect};

pub(super) const NATIVE: &str = "test-subscriber";
const TOOLS: [&str; 36] = [
    "canvas_list",
    "canvas_open",
    "canvas_read",
    "canvas_describe",
    "canvas_get_jsx",
    "canvas_screenshot",
    "canvas_render_jsx",
    "canvas_create_frame",
    "canvas_update",
    "canvas_set_layout",
    "canvas_set_text",
    "canvas_set_fill",
    "canvas_structure",
    "canvas_query",
    "canvas_variables",
    "canvas_export_code",
    "canvas_models",
    "canvas_tools",
    "canvas_tool_schema",
    "canvas_generate_image",
    "canvas_generate_audio",
    "canvas_generation_status",
    "canvas_media_probe",
    "canvas_media_frame",
    "canvas_timeline_read",
    "canvas_timeline_edit",
    "canvas_media_transcribe",
    "canvas_motion_write",
    "canvas_motion_blocks",
    "canvas_motion_check",
    "canvas_timeline_look",
    "canvas_render_start",
    "canvas_render_status",
    "canvas_render_cancel",
    "browser_read",
    "canvas_apply",
];

struct NoEffects;
impl SessionControl for NoEffects {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        false
    }
    fn request_shell_effect(&self, _: String, _: u64, _: WireShellEffect) -> bool {
        false
    }
}

#[derive(Default)]
pub(super) struct Hold(Mutex<Vec<ServerTransportFrame>>);
impl AppChannel for Hold {
    fn send(&self, frame: ServerTransportFrame) -> bool {
        self.0.lock().unwrap().push(frame);
        true // accepted, never answered: the call stays retained until settled or its deadline
    }
    fn send_session_ended(&self, _: String) -> bool {
        true
    }
}

/// Fields drop in order: session and daemon release sockets/files before the directory goes.
pub(super) struct Lab {
    pub(super) session: Option<Session>,
    pub(super) principal: Principal,
    _started: Arc<Started>,
    provider: Arc<dyn Provider>,
    pub(super) daemon: crate::boot::Daemon,
    pub(super) worktree: String,
    pub(super) foreign: String,
    _guard: tempfile::TempDir,
}

fn ctx(subscriber: &str) -> RequestContext {
    RequestContext {
        principal: VerifiedPrincipal {
            user_id: "user-1".into(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: subscriber.into(),
        control: None,
    }
}

pub(super) fn catalog() -> Vec<ToolDescriptor> {
    TOOLS
        .iter()
        .map(|name| ToolDescriptor {
            name: (*name).into(),
            title: None,
            description: "Test tool.".into(),
            input_schema: json!({"type": "object"}),
            effect: Effect::Read,
            scope: None,
            timeout_ms: None,
            max_in_flight: None,
            class: ToolClass::Call,
        })
        .collect()
}

/// Which workspace the real hub session announces in its hello (retained as `context.workspace_path`).
#[derive(Clone, Copy)]
pub(super) enum Hello {
    Owned,
    Foreign,
    Absent,
}

pub(super) fn lab() -> Lab {
    lab_with(Hello::Owned)
}

pub(super) fn lab_with(announced: Hello) -> Lab {
    let guard = tempfile::tempdir().unwrap();
    let scratch = guard.path().canonicalize().unwrap();
    let (worktree, foreign) = (scratch.join("worktree"), scratch.join("foreign"));
    fs::create_dir_all(&worktree).unwrap();
    fs::create_dir_all(&foreign).unwrap();
    // These tests drive retained calls directly; perpetual workers and the
    // Memory child must not outlive this disposable authorization fixture.
    let daemon = crate::boot::boot_test_fixture(&scratch.join("data")).unwrap();
    daemon.services.store.lock_connection().unwrap().execute_batch(&format!(
        "INSERT INTO users(id,email,updated_at,last_seen_at)
           VALUES('user-1','a@example.test',1,1),('user-2','b@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo-1','user-1','Exec','local','{a}','main',1,1),('repo-2','user-2','Other','local','{b}','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('thread-1','repo-1','user-1','Chat',1,1,1,'main','{a}'),('thread-2','repo-2','user-2','Chat',1,1,1,'main','{b}');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at) VALUES('conv-auth','thread-1','user-1','Test','codex',1,1);",
        a = worktree.display(), b = foreign.display()
    )).unwrap();
    let services = &daemon.services;
    services.accounts.attest_fixture(Some("user-1"));
    services.session.bind(
        NATIVE.into(),
        Some(ctx("user-1").principal),
        73,
        Arc::new(NoEffects),
    );
    let started = Started::register(&services.mcp);
    services
        .app_tools
        .attach(NATIVE, Arc::new(Hold::default()), catalog(), None);
    let provider = services
        .app_tools
        .current
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .registered
        .clone();
    let hello = worktree.to_string_lossy().into_owned();
    let announced = match announced {
        Hello::Owned => Some(hello.clone()),
        Hello::Foreign => Some(foreign.to_string_lossy().into_owned()),
        Hello::Absent => None,
    };
    let now = services.now_ms();
    let token = services
        .store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conv-auth",
            &exec_domain::store::mcp_capabilities::CapabilityGrant {
                run_id: None,
                orchestration: exec_domain::orchestration::types::OrchestrationAccess::None,
                deadline_at_ms: now + 60_000,
            },
            now,
        )
        .unwrap();
    let authority = crate::mcp::StoreAuthority::with_native_accounts(
        services.store.clone(),
        Arc::new(exec_domain::SystemClock),
        services.accounts.clone(),
        services.session.clone(),
    );
    let principal = Principal::Conversation(authority.verify(&token).unwrap());
    let session =
        Session::start_with_token(&services.mcp, &started, announced.as_deref(), Some(&token));
    Lab {
        session: Some(session),
        principal,
        _started: started,
        provider,
        daemon,
        worktree: hello,
        foreign: foreign.to_string_lossy().into_owned(),
        _guard: guard,
    }
}

impl Lab {
    pub(super) fn session_id(&self) -> String {
        self.session.as_ref().unwrap().id.clone()
    }

    /// A real retained call. The guard settles it and joins its thread (4 s deadline bound) on drop.
    pub(super) fn hold(
        &self,
        call_id: &str,
        tool: &str,
        principal: Principal,
        arguments: Value,
    ) -> Held {
        let provider = self.provider.clone();
        let call = ToolCall {
            call_id: call_id.into(),
            session: self.session_id(),
            tool: tool.into(),
            principal,
            arguments,
            deadline: Instant::now() + Duration::from_secs(4),
        };
        let handle = thread::spawn(move || {
            let _ = provider.call(call);
        });
        let tools = self.daemon.services.app_tools.clone();
        let until = Instant::now() + Duration::from_secs(2);
        while tools.trusted_call(NATIVE, call_id).is_none() {
            assert!(Instant::now() < until, "the call was never retained");
            thread::sleep(Duration::from_millis(5));
        }
        Held {
            tools,
            call_id: call_id.into(),
            handle: Some(handle),
        }
    }

    pub(super) fn authorize(&self, subscriber: &str, payload: Value) -> Result<Value, String> {
        crate::dispatch::dispatch_unary(
            &self.daemon.services,
            &ctx(subscriber),
            "authorize_studio_mcp",
            payload,
        )
        .map_err(|error| error.code.to_owned())
    }
    pub(super) fn worktrees(&self, call_id: &str) -> Result<Value, String> {
        crate::dispatch::dispatch_unary(
            &self.daemon.services,
            &ctx(NATIVE),
            "authorize_studio_worktrees",
            json!({"call_id": call_id}),
        )
        .map_err(|error| error.code.to_owned())
    }
}

pub(super) struct Held {
    tools: Arc<AppTools>,
    call_id: String,
    handle: Option<JoinHandle<()>>,
}
impl Drop for Held {
    fn drop(&mut self) {
        self.tools
            .settle(NATIVE, &self.call_id, Ok(json!({}).into()));
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

pub(super) fn open_create(lab: &Lab, call: &str) -> Held {
    lab.hold(
        call,
        "canvas_open",
        lab.principal.clone(),
        json!({"create": {"title": "T", "worktree": lab.worktree}}),
    )
}
