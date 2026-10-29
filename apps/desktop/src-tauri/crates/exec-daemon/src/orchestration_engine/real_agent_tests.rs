//! Manual real-vendor proof. Disposable roots, a disposable socket, and a disposable git worktree.
//! The root agent is a real Codex CLI that reaches the hub through the real `exec-mcp` relay.
//! Its helpers are played by this test, so the proof is the model's own tool calls and the
//! files they leave behind. Run alone: `-- --ignored --test-threads=1`, with an outer 300s timeout.

use std::collections::HashSet;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::json;

use super::e2e_fixture::{git, write, E2e, LIB_V1};

const LIMIT: Duration = Duration::from_secs(240);

const PROMPT: &str = "You coordinate a race using the exec MCP tools only. \
1. Call orchestration_catalog. \
2. Call orchestration_delegate once with two items, names fast_a and fast_b, role implementer, \
isolation worktree, task: make src/lib.rs answer() faster and report a p99_ns metric. \
3. Call orchestration_wait until both have sent a result, reading orchestration_status. \
4. Call orchestration_lease with action promote and winnerPath set to the path with the smaller p99_ns. \
Then reply with the single word DONE.";

fn exec_mcp() -> PathBuf {
    std::env::var_os("EXEC_MCP_BIN")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/debug/exec-mcp")
        })
}

/// Do what a helper would: edit the file in its own worktree and report a metric.
fn play_worker(e2e: &E2e, name: &str, metric: u64) {
    let path = format!("/root/{name}");
    let dir = PathBuf::from(e2e.worker_column(&path, "w.child_worktree_path"));
    write(&dir.join("src/lib.rs"), &format!("{LIB_V1}// {name}\n"));
    let reply = e2e.worker(&path).call(
        "orchestration_send",
        json!({"to": "parent", "kind": "result", "outcome": "ok", "text": format!("{name} ready"),
               "metrics": {"p99_ns": metric}, "key": format!("real-{name}")}),
    );
    assert!(reply.get("code").is_none(), "{reply}");
}

fn launched(e2e: &E2e, names: &[&str]) -> Vec<String> {
    names
        .iter()
        .filter(|n| {
            !e2e.worker_column(&format!("/root/{n}"), "w.child_worktree_path")
                .is_empty()
        })
        .map(|n| n.to_string())
        .collect()
}

#[test]
#[ignore = "requires an installed authenticated Codex CLI; explicit disposable real-agent gate"]
fn a_real_codex_root_races_two_worktrees_and_promotes_the_winner() {
    let relay = exec_mcp();
    assert!(
        relay.is_file(),
        "build exec-mcp first or set EXEC_MCP_BIN: {relay:?}"
    );
    let e2e = E2e::new();
    let env = format!(
        "mcp_servers.exec.env={{EXEC_MCP_SOCKET=\"{}\",EXEC_MCP_TOKEN=\"{}\"}}",
        e2e.socket.display(),
        e2e.root_token
    );
    let mut codex = Command::new("codex")
        .current_dir(&e2e.parent)
        .args(["exec", "--skip-git-repo-check", "--full-auto"])
        .args([
            "-c",
            &format!("mcp_servers.exec.command=\"{}\"", relay.display()),
        ])
        .args(["-c", &env])
        .arg(PROMPT)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("codex starts");

    let names = ["fast_a", "fast_b"];
    let mut played: HashSet<String> = HashSet::new();
    let deadline = Instant::now() + LIMIT;
    let exit = loop {
        e2e.tick();
        for name in launched(&e2e, &names) {
            if played.insert(name.clone()) {
                play_worker(&e2e, &name, if name == "fast_a" { 900 } else { 400 });
            }
        }
        if let Some(status) = codex.try_wait().unwrap() {
            break status;
        }
        assert!(
            Instant::now() < deadline,
            "the real agent did not finish in {LIMIT:?}"
        );
        std::thread::sleep(Duration::from_millis(250));
    };
    let output = codex.wait_with_output().unwrap();
    let transcript = String::from_utf8_lossy(&output.stdout).into_owned();
    assert!(
        exit.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(played.len(), 2, "the model delegated both racers");

    let winner = std::fs::read_to_string(e2e.parent.join("src/lib.rs")).unwrap();
    assert!(
        winner.contains("// fast_b"),
        "the faster racer was promoted: {winner}\n{transcript}"
    );
    let rsi = e2e.roots.worktrees.join(".rsi").join(&e2e.run_id);
    assert!(
        !rsi.exists() || std::fs::read_dir(&rsi).unwrap().next().is_none(),
        "no racer worktree remains"
    );
    assert_eq!(git(&e2e.parent, &["worktree", "list"]).lines().count(), 1);
}
