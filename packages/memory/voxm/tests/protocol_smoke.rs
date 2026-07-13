//! End-to-end stdio protocol smoke test: spawns the real `voxm` binary (built
//! by cargo before tests run) and drives it exactly the way
//! `packages/core/src/memory/voxmClient.ts` will \u2014 NDJSON in on stdin,
//! NDJSON out on stdout. Proves the whole ready/write/search/code_search/
//! forget/shutdown cycle works as one process, not just unit-level.

use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use tempfile::tempdir;

struct Proc {
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    lines: std::io::Lines<BufReader<std::process::ChildStdout>>,
}

impl Proc {
    fn spawn(data_dir: &std::path::Path) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_voxm"))
            .arg("--data-dir")
            .arg(data_dir)
            .arg("--dev-plaintext")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn voxm");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        Self {
            child,
            stdin,
            lines: BufReader::new(stdout).lines(),
        }
    }

    fn send(&mut self, json: &str) {
        writeln!(self.stdin, "{json}").unwrap();
        self.stdin.flush().unwrap();
    }

    fn recv(&mut self) -> serde_json::Value {
        let line = self
            .lines
            .next()
            .expect("expected a line")
            .expect("io error");
        serde_json::from_str(&line).expect("valid json line")
    }
}

impl Drop for Proc {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn ready_write_search_forget_shutdown_cycle() {
    let dir = tempdir().unwrap();
    let mut proc = Proc::spawn(dir.path());

    let ready = proc.recv();
    assert_eq!(ready["t"], "ready");
    assert_eq!(ready["v"], 1);

    proc.send(
        r#"{"t":"write","id":"w1","node":{"kind":"fact","text":"Sam said payment retry policy is risky","source":{"kind":"meeting"},"scope":{"kind":"user","userId":"u1"},"importance":0.8}}"#,
    );
    let ack = proc.recv();
    assert_eq!(ack["t"], "ack");
    assert_eq!(ack["id"], "w1");

    proc.send(r#"{"t":"search","id":"q1","query":"payment retry policy","limit":8}"#);
    let result = proc.recv();
    assert_eq!(result["t"], "result");
    assert_eq!(result["id"], "q1");
    let hits = result["hits"].as_array().unwrap();
    assert_eq!(hits.len(), 1);
    assert!(hits[0]["text"].as_str().unwrap().contains("payment retry"));
    let id = hits[0]["id"].as_str().unwrap().to_string();

    proc.send(&format!(r#"{{"t":"forget","id":"f1","target":"{id}"}}"#));
    let ack2 = proc.recv();
    assert_eq!(ack2["t"], "ack");

    proc.send(r#"{"t":"search","id":"q2","query":"payment retry policy","limit":8}"#);
    let result2 = proc.recv();
    assert_eq!(result2["hits"].as_array().unwrap().len(), 0);

    proc.send(r#"{"t":"shutdown"}"#);
    let status = proc.child.wait().unwrap();
    assert!(status.success());
}

#[test]
fn code_search_requires_index_workspace_first_then_finds_symbols() {
    let dir = tempdir().unwrap();
    let workspace = tempdir().unwrap();
    std::fs::write(
        workspace.path().join("dialogue.ts"),
        "export function transcribeOnce() {}\n",
    )
    .unwrap();

    let mut proc = Proc::spawn(dir.path());
    let _ready = proc.recv();

    // Before indexing, code_search is empty (never crashes on an unknown
    // workspace id).
    proc.send(r#"{"t":"code_search","id":"c0","query":"transcribeOnce","workspaceId":"ws1"}"#);
    let empty = proc.recv();
    assert_eq!(empty["refs"].as_array().unwrap().len(), 0);

    let root = workspace.path().to_string_lossy().replace('\\', "\\\\");
    proc.send(&format!(
        r#"{{"t":"index_workspace","id":"i1","workspaceId":"ws1","root":"{root}"}}"#
    ));
    let index_ack = proc.recv();
    assert_eq!(index_ack["t"], "index_ack");
    assert_eq!(index_ack["indexed"], 1);

    proc.send(r#"{"t":"code_search","id":"c1","query":"transcribeOnce","workspaceId":"ws1","mode":"symbol"}"#);
    let result = proc.recv();
    let refs = result["refs"].as_array().unwrap();
    assert_eq!(refs.len(), 1);
    assert_eq!(refs[0]["symbol"], "transcribeOnce");

    proc.send(r#"{"t":"shutdown"}"#);
    proc.child.wait().unwrap();
}

#[test]
fn stats_returns_resource_counters_after_a_write() {
    let dir = tempdir().unwrap();
    let mut proc = Proc::spawn(dir.path());
    let _ready = proc.recv();

    proc.send(
        r#"{"t":"write","id":"w1","node":{"kind":"fact","text":"user prefers concise answers","source":{"kind":"user"},"scope":{"kind":"user","userId":"u1"},"importance":0.5}}"#,
    );
    proc.recv(); // ack

    proc.send(r#"{"t":"stats","id":"s1"}"#);
    let stats = proc.recv();
    assert_eq!(stats["t"], "stats_result");
    assert_eq!(stats["stats"]["nodeCount"], 1);
    assert!(stats["stats"]["walBytes"].as_u64().unwrap_or(0) > 0);

    proc.send(r#"{"t":"shutdown"}"#);
    proc.child.wait().unwrap();
}

#[test]
fn export_and_import_round_trips_nodes() {
    let src_dir = tempdir().unwrap();
    let mut proc = Proc::spawn(src_dir.path());
    let _ready = proc.recv();

    proc.send(
        r#"{"t":"write","id":"w1","node":{"kind":"fact","text":"auth uses Clerk","source":{"kind":"agent"},"scope":{"kind":"user","userId":"u1"},"importance":0.8}}"#,
    );
    proc.recv(); // ack

    proc.send(r#"{"t":"export","id":"e1"}"#);
    let export_resp = proc.recv();
    assert_eq!(export_resp["t"], "export_result");
    assert_eq!(export_resp["nodes"].as_array().unwrap().len(), 1);
    assert_eq!(export_resp["truncated"], false);
    let nodes = export_resp["nodes"].clone();

    proc.send(r#"{"t":"shutdown"}"#);
    proc.child.wait().unwrap();

    // Import into a fresh store.
    let dst_dir = tempdir().unwrap();
    let mut proc2 = Proc::spawn(dst_dir.path());
    proc2.recv(); // ready
    let import_msg = format!(
        "{{\"t\":\"import\",\"id\":\"i1\",\"nodes\":{},\"edges\":[]}}",
        nodes
    );
    proc2.send(&import_msg);
    let import_resp = proc2.recv();
    assert_eq!(import_resp["t"], "import_result");
    assert_eq!(import_resp["imported"], 1);

    proc2.send(r#"{"t":"search","id":"q1","query":"auth Clerk"}"#);
    let result = proc2.recv();
    assert_eq!(result["hits"].as_array().unwrap().len(), 1);

    proc2.send(r#"{"t":"shutdown"}"#);
    proc2.child.wait().unwrap();
}

#[test]
fn crud_protocol_create_get_list_update_pin_delete_cycle() {
    let dir = tempdir().unwrap();
    let mut proc = Proc::spawn(dir.path());
    let _ready = proc.recv();

    proc.send(
        r#"{"t":"create","id":"c1","node":{"kind":"fact","text":"Memory CRUD is service-owned","source":{"kind":"user"},"scope":{"kind":"user","userId":"u1"},"importance":0.7}}"#,
    );
    let created = proc.recv();
    assert_eq!(created["t"], "node_result");
    assert_eq!(created["id"], "c1");
    let id = created["node"]["id"].as_str().unwrap().to_string();

    proc.send(&format!(r#"{{"t":"get","id":"g1","target":"{id}"}}"#));
    let got = proc.recv();
    assert_eq!(got["t"], "get_result");
    assert_eq!(got["node"]["text"], "Memory CRUD is service-owned");

    proc.send(r#"{"t":"list","id":"l1","filters":{"kinds":["fact"]},"limit":8}"#);
    let listed = proc.recv();
    assert_eq!(listed["t"], "list_result");
    assert_eq!(listed["nodes"].as_array().unwrap().len(), 1);

    proc.send(&format!(
        r#"{{"t":"update","id":"u1","target":"{id}","patch":{{"text":"Memory CRUD has typed update","tags":["reviewed"]}}}}"#
    ));
    let updated = proc.recv();
    assert_eq!(updated["t"], "node_result");
    assert_eq!(updated["node"]["text"], "Memory CRUD has typed update");
    assert_eq!(updated["node"]["tags"][0], "reviewed");

    proc.send(&format!(
        r#"{{"t":"pin","id":"p1","target":"{id}","pinned":true}}"#
    ));
    let pinned = proc.recv();
    assert_eq!(pinned["t"], "node_result");
    assert!(pinned["node"]["tags"]
        .as_array()
        .unwrap()
        .iter()
        .any(|tag| tag.as_str() == Some("pinned")));

    proc.send(&format!(r#"{{"t":"delete","id":"d1","target":"{id}"}}"#));
    let deleted = proc.recv();
    assert_eq!(deleted["t"], "ack");

    proc.send(&format!(r#"{{"t":"get","id":"g2","target":"{id}"}}"#));
    let missing = proc.recv();
    assert_eq!(missing["t"], "get_result");
    assert!(missing.get("node").is_none());

    proc.send(r#"{"t":"shutdown"}"#);
    proc.child.wait().unwrap();
}
