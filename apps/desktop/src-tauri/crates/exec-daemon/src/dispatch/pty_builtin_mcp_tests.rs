//! Real native terminal launches own tool authority without exposing a bearer token.
use super::*;
use crate::capabilities::SessionControl;
use crate::wire::WireShellEffect;
use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;
use std::time::{Duration, Instant};

#[path = "pty_builtin_relay_tests.rs"]
mod relay_tests;

struct NoEffects;
impl SessionControl for NoEffects {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        false
    }
    fn request_shell_effect(&self, _: String, _: u64, _: WireShellEffect) -> bool {
        false
    }
}
struct Fixture {
    daemon: crate::boot::Daemon,
    worktree: std::path::PathBuf,
    receipt: std::path::PathBuf,
    _root: tempfile::TempDir,
}
impl Fixture {
    fn new(script: impl FnOnce(&std::path::Path) -> String) -> Self {
        let root = tempfile::Builder::new()
            .prefix("exec-terminal-")
            .tempdir_in("/tmp")
            .unwrap();
        let worktree = root.path().join("checkout");
        std::fs::create_dir(&worktree).unwrap();
        let worktree = worktree.canonicalize().unwrap();
        let receipt = root.path().join("receipt");
        let vendor = root.path().join("droid-fixture");
        std::fs::write(
            &vendor,
            format!(
                "#!/usr/bin/python3\nimport os,pathlib\nreceipt_path={:?}\ndef publish_receipt(value):\n    temporary=pathlib.Path(receipt_path+'.tmp')\n    temporary.write_text(value)\n    os.replace(temporary,receipt_path)\n{}",
                receipt.to_str().unwrap(), script(root.path())
            ),
        )
        .unwrap();
        std::fs::set_permissions(&vendor, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mut daemon = crate::boot::boot_test_fixture(&root.path().join("data")).unwrap();
        daemon.services.mcp_command = Some(std::env::current_exe().unwrap());
        let services = &daemon.services;
        services.store.lock_connection().unwrap().execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','a@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('p','u','Test','local','{}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('t','p','u','Test',1,1,1,'main','{}');",
            worktree.display(), worktree.display()
        )).unwrap();
        services
            .store
            .set_harness_executable_path("u", "droid", vendor.to_str(), 1)
            .unwrap();
        services.accounts.attest_fixture(Some("u"));
        let principal = exec_domain::VerifiedPrincipal {
            user_id: "u".into(),
            organization_id: None,
            organization_role: None,
        };
        services
            .session
            .bind("native".into(), Some(principal), 1, Arc::new(NoEffects));
        Self {
            daemon,
            worktree,
            receipt,
            _root: root,
        }
    }
    fn launch_result(&self) -> Result<serde_json::Value, exec_domain::reliability::ServiceError> {
        let context = RequestContext {
            principal: self.daemon.services.session.principal().unwrap(),
            subscriber_id: "native".into(),
            control: None,
        };
        super::super::pty::dispatch_stream(
            &self.daemon.services,
            &context,
            "pty_create_agent",
            serde_json::json!({
                "id":"terminal-proof", "thread_id":"t", "agent_id":"terminal:curated:droid", "cols":80,"rows":24
            }),
        )
    }
    fn launch(&self) {
        self.launch_result().unwrap();
    }
    fn receipt(&self) -> String {
        let until = Instant::now() + Duration::from_secs(10);
        while !self.receipt.is_file() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
        std::fs::read_to_string(&self.receipt).expect("bounded fixture receipt")
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.daemon.services.ptys.close_all();
    }
}

#[test]
fn native_terminal_launch_receives_builtin_mcp_authority() {
    let fixture = Fixture::new(|_| {
        "import os,time\npublish_receipt(str(os.getpid())+':'+('present' if os.environ.get('EXEC_MCP_TOKEN') else 'missing'))\ntime.sleep(5)\n".into()
    });
    fixture.launch();
    let receipt = fixture.receipt();
    let (process_id, token) = receipt.split_once(':').unwrap();
    assert_eq!(
        token, "missing",
        "unrelated MCP children must not inherit a bearer token"
    );
    let services = &fixture.daemon.services;
    let grants = services.ptys.tool_grants();
    let scope = grants
        .for_process(process_id.parse().unwrap())
        .expect("native process authority");
    assert_eq!(scope.workspace_path, fixture.worktree.to_str().unwrap());
    assert_eq!(scope.thread_id, "t");
    assert!(services
        .mcp
        .terminal_for_process(process_id.parse().unwrap())
        .is_some());
    let mut altered = scope.clone();
    altered.thread_id = "foreign-thread".into();
    assert!(!grants.valid(&altered));
    services
        .ptys
        .close_supervised_confirmed("terminal-proof")
        .unwrap();
    assert!(
        !grants.valid(&scope),
        "closing the terminal revokes its exact grant"
    );
}

#[test]
fn native_missing_relay_and_invalid_droid_config_fail_before_spawning() {
    let mut fixture = Fixture::new(|_| "raise RuntimeError('must not start')".into());
    fixture.daemon.services.mcp_command = None;
    assert_eq!(
        fixture.launch_result().unwrap_err().code,
        "terminal_tools_unavailable"
    );
    assert!(!fixture.daemon.services.ptys.is_live("terminal-proof"));
    fixture.daemon.services.mcp_command = Some(std::env::current_exe().unwrap());
    std::fs::create_dir(fixture.worktree.join(".factory")).unwrap();
    let config = fixture.worktree.join(".factory/mcp.json");
    std::fs::write(&config, "invalid").unwrap();
    assert_eq!(
        fixture.launch_result().unwrap_err().code,
        "terminal_tools_unavailable"
    );
    assert_eq!(std::fs::read_to_string(&config).unwrap(), "invalid");
    assert!(!fixture.daemon.services.ptys.is_live("terminal-proof"));
    std::fs::write(config, "{}").unwrap();
    fixture.launch_result().unwrap();
}

#[test]
fn native_terminal_receipt_is_visible_only_after_complete_write() {
    let fixture = Fixture::new(|root| {
        format!(
            r#"import time
original_write=pathlib.Path.write_text
writing=pathlib.Path({writing:?})
release=pathlib.Path({release:?})
def paused_write(path,value,*args,**kwargs):
    with path.open('w') as output:
        output.write(value[:1]);output.flush()
        original_write(writing,'ready')
        deadline=time.monotonic()+5
        while not release.exists():
            if time.monotonic()>=deadline:raise RuntimeError('publication barrier timed out')
            time.sleep(.01)
        output.write(value[1:])
pathlib.Path.write_text=paused_write
publish_receipt('{{"complete":true}}')
time.sleep(5)
"#,
            writing = root.join("writing").to_str().unwrap(),
            release = root.join("release").to_str().unwrap(),
        )
    });
    fixture.launch();
    let writing = fixture._root.path().join("writing");
    let until = Instant::now() + Duration::from_secs(10);
    while !writing.is_file() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(writing.is_file(), "child reached the publication barrier");
    let partial_visible = fixture.receipt.is_file();
    std::fs::write(fixture._root.path().join("release"), "continue").unwrap();
    assert!(
        !partial_visible,
        "an incomplete receipt must never be published"
    );
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&fixture.receipt()).unwrap(),
        serde_json::json!({"complete": true})
    );
}
