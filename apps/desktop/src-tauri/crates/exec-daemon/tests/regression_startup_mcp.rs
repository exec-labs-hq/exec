use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

struct Daemon(Child);

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn startup_does_not_run_external_agent_mcp_discovery() {
    let root = tempfile::tempdir_in("/tmp").unwrap();
    let home = root.path().join("home");
    let data = root.path().join("data");
    let bin = root.path().join("bin");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&bin).unwrap();
    let marker = root.path().join("agent-probe");
    let relay = bin.join("exec-mcp");
    executable(&relay, "#!/bin/sh\nexit 0\n");
    executable(&bin.join("podman"), "#!/bin/sh\nexit 1\n");
    for agent in ["copilot", "qwen", "grok", "agy"] {
        executable(
            &bin.join(agent),
            "#!/bin/sh\nif [ \"$*\" = 'mcp list' ]; then : > \"$EXEC_TEST_PROBE_MARKER\"; fi\nprintf '%s\\n' '{\"mcpServers\":{\"exec\":{}}}'\n",
        );
    }
    let mut daemon = Daemon(
        Command::new(env!("CARGO_BIN_EXE_execd"))
            // Keep this fixture from publishing the shared macOS /tmp/execd.sock link.
            .arg("--headless")
            .args(["--home-root", home.to_str().unwrap()])
            .args(["--data-root", data.to_str().unwrap()])
            .env("HOME", &home)
            .env("PATH", &bin)
            .env("SHELL", "/bin/false")
            .env("EXEC_OSS_MODE", "1")
            .env("EXEC_LOG_DIR", root.path().join("logs"))
            .env("EXEC_MCP_COMMAND", &relay)
            .env("EXEC_TEST_PROBE_MARKER", &marker)
            .current_dir(root.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let ready_by = Instant::now() + Duration::from_secs(20);
    while UnixStream::connect(data.join("execd.sock")).is_err() {
        assert!(
            daemon.0.try_wait().unwrap().is_none(),
            "daemon exited during startup"
        );
        assert!(Instant::now() < ready_by, "daemon did not start listening");
        std::thread::sleep(Duration::from_millis(20));
    }

    let observe_until = Instant::now() + Duration::from_secs(1);
    while Instant::now() < observe_until {
        assert!(
            !marker.exists(),
            "daemon startup ran an agent's mcp list command"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn executable(path: &Path, source: &str) {
    fs::write(path, source).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}
