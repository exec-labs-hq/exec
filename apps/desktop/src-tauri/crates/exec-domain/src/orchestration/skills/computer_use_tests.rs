//! Behavioral tests for the published Computer Use driver.
//!
//! The driver runs inside third-party agents, so every failure must reach the
//! agent as a non-zero exit with a reason. It must never print success, guess
//! an endpoint, or send input when Exec cannot confirm where that input lands.

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Command, Output};

use super::computer_use::COMPUTER_USE_FILES;

const ENDPOINT_VARIABLES: &[&str] = &["EXEC_BROWSER_MCP_URL", "EXEC_BROWSER_MCP_TOKEN"];
const TOKEN: &str = "test-token";

struct Sandbox(PathBuf);

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Write the published driver into an empty home so no user config leaks in.
fn sandbox() -> Sandbox {
    let root = std::env::temp_dir().join(format!("exec-computer-use-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let driver = COMPUTER_USE_FILES
        .iter()
        .find(|file| file.path == "driver.py")
        .unwrap();
    std::fs::write(root.join("driver.py"), driver.contents).unwrap();
    Sandbox(root)
}

fn run(sandbox: &Sandbox, endpoint: Option<&str>, args: &[&str]) -> Output {
    let mut command = Command::new("python3");
    command.arg(sandbox.0.join("driver.py")).args(args).env("HOME", &sandbox.0);
    for name in ENDPOINT_VARIABLES {
        command.env_remove(name);
    }
    if let Some(url) = endpoint {
        command.env("EXEC_BROWSER_MCP_URL", format!("{url}/mcp"));
        command.env("EXEC_BROWSER_MCP_TOKEN", TOKEN);
    }
    command.output().unwrap()
}

/// An address nothing listens on: bind an ephemeral port, then release it.
fn closed_endpoint() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    format!("http://{}", listener.local_addr().unwrap())
}

/// Serve one canned JSON response per request, for `requests` requests.
///
/// A request without the endpoint bearer gets 401, as the real routes do.
fn fake_exec(requests: usize, body: &'static str) -> String {
    fake_exec_with(requests, "200 OK", body)
}

fn fake_exec_with(requests: usize, status: &'static str, body: &'static str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming().take(requests) {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut length = 0usize;
            let mut authorized = false;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
                authorized |= line.trim() == format!("Authorization: Bearer {TOKEN}");
                if line == "\r\n" || line.is_empty() {
                    break;
                }
            }
            std::io::Read::read_exact(&mut reader, &mut vec![0; length]).unwrap();
            let (status, body) = if authorized { (status, body) } else { ("401 Unauthorized", r#"{"error":"Unauthorized."}"#) };
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).unwrap();
        }
    });
    url
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

#[test]
fn an_unreachable_exec_is_a_failure_not_a_silent_success() {
    let sandbox = sandbox();
    let output = run(&sandbox, Some(&closed_endpoint()), &["frame", "/dev/null"]);
    assert_eq!(output.status.code(), Some(1), "{}", stderr(&output));
    assert!(stderr(&output).contains("Could not reach Exec"), "{}", stderr(&output));
}

#[test]
fn an_unknown_endpoint_is_reported_instead_of_guessing_a_port() {
    let sandbox = sandbox();
    let output = run(&sandbox, None, &["frame", "/dev/null"]);
    assert_eq!(output.status.code(), Some(1), "{}", stderr(&output));
    assert!(stderr(&output).contains("Exec is not running"), "{}", stderr(&output));
}

#[test]
fn open_fails_without_claiming_a_live_view_when_exec_is_unreachable() {
    let sandbox = sandbox();
    let output = run(&sandbox, Some(&closed_endpoint()), &["open", "Calculator"]);
    assert_eq!(output.status.code(), Some(1), "{}", stderr(&output));
    assert!(!String::from_utf8_lossy(&output.stdout).contains("live"));
}

#[test]
fn open_fails_when_exec_could_not_move_the_window_to_the_agent_display() {
    let sandbox = sandbox();
    let exec = fake_exec(1, r#"{"status":"opened","placed":false}"#);
    let output = run(&sandbox, Some(&exec), &["open", "Calculator"]);
    assert_eq!(output.status.code(), Some(1), "{}", stderr(&output));
    assert!(stderr(&output).contains("agent display"), "{}", stderr(&output));
}

#[test]
fn open_succeeds_only_when_exec_confirms_placement() {
    let sandbox = sandbox();
    let exec = fake_exec(1, r#"{"status":"opened","placed":true}"#);
    let output = run(&sandbox, Some(&exec), &["open", "Calculator"]);
    assert_eq!(output.status.code(), Some(0), "{}", stderr(&output));
    assert!(String::from_utf8_lossy(&output.stdout).contains("Opened Calculator"));
}

#[test]
fn an_unknown_command_is_a_usage_error() {
    let sandbox = sandbox();
    let output = run(&sandbox, Some(&closed_endpoint()), &["dance"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("usage"), "{}", stderr(&output));
}

#[test]
fn input_stops_with_the_takeover_code_once_the_person_closes_the_mirror() {
    let sandbox = sandbox();
    let exec = fake_exec_with(
        1,
        "409 Conflict",
        r#"{"status":"taken_over","error":"Computer use is not active. The person closed it."}"#,
    );
    let output = run(&sandbox, Some(&exec), &["click", "10", "10"]);
    assert_eq!(output.status.code(), Some(2), "{}", stderr(&output));
    assert!(stderr(&output).contains("The person closed it."), "{}", stderr(&output));
    assert!(!String::from_utf8_lossy(&output.stdout).contains("Clicked"));
}
