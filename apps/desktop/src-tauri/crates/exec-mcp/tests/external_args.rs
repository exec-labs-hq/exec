//! The real binary refuses malformed external arguments before touching the socket.
use std::os::unix::net::UnixListener;
use std::process::{Command, Stdio};

#[test]
fn malformed_arguments_exit_without_connecting() {
    let dir = std::env::temp_dir().join(format!("exec-mcp-args-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let socket = dir.join("s.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    listener.set_nonblocking(true).unwrap();
    for args in [
        vec!["--connection", "c"],
        vec![
            "--connection",
            "c",
            "--workspace",
            "rel",
            "--toolsets",
            "browser",
        ],
        vec![
            "--connection",
            "c",
            "--workspace",
            "/w",
            "--toolsets",
            "browser",
            "--canvas-only",
        ],
    ] {
        let out = Command::new(env!("CARGO_BIN_EXE_exec-mcp"))
            .args(&args)
            .env("EXEC_MCP_SOCKET", &socket)
            .stdin(Stdio::null())
            .output()
            .unwrap();
        assert!(!out.status.success(), "{args:?}");
        assert!(out.stdout.is_empty());
        assert!(listener.accept().is_err(), "connected for {args:?}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}
