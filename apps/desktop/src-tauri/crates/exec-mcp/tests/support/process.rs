use super::Socket;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::Shutdown;
use std::os::fd::AsRawFd;
use std::process::{Child, ChildStdout, Command, Output, Stdio};
use std::thread;
use std::time::{Duration, Instant};

pub struct Stub {
    child: Option<Child>,
    stdout: BufReader<ChildStdout>,
    observed: Vec<u8>,
}
impl Stub {
    pub fn spawn(socket: &Socket, args: &[&str], token: Option<&str>) -> Self {
        Self::spawn_with_env(socket, args, token, &[])
    }

    /// `spawn` plus extra environment entries (the process still starts from a cleared environment).
    pub fn spawn_with_env(
        socket: &Socket,
        args: &[&str],
        token: Option<&str>,
        env: &[(&str, &str)],
    ) -> Self {
        let mut command = Command::new(env!("CARGO_BIN_EXE_exec-mcp"));
        command
            .args(args)
            .env_clear()
            .env("EXEC_MCP_SOCKET", &socket.path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(token) = token {
            command.env("EXEC_MCP_TOKEN", token);
        }
        command.envs(env.iter().copied());
        let mut child = command.spawn().unwrap();
        let requests = [
            json!({"jsonrpc":"2.0","id":0,"method":"initialize",
            "params":{"protocolVersion":"2025-06-18"}}),
            json!({"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/call",
                "params":{"name":"canvas_list","arguments":{}}}),
        ];
        let mut stdin = child.stdin.take().unwrap();
        for request in requests {
            let mut line = serde_json::to_vec(&request).unwrap();
            line.push(b'\n');
            if stdin.write_all(&line).is_err() {
                break;
            }
        }
        child.stdin = Some(stdin);
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Self {
            child: Some(child),
            stdout,
            observed: Vec::new(),
        }
    }

    pub fn response(&mut self) -> Value {
        if self.stdout.buffer().is_empty() {
            let mut descriptor = libc::pollfd {
                fd: self.stdout.get_ref().as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            // The descriptor belongs to this child's live stdout; one bounded poll.
            assert!(
                unsafe { libc::poll(&mut descriptor, 1, 3000) } > 0,
                "stub did not answer within three seconds"
            );
        }
        let mut line = String::new();
        assert!(
            self.stdout.read_line(&mut line).unwrap() > 0,
            "stub ended before answering"
        );
        self.observed.extend_from_slice(line.as_bytes());
        serde_json::from_str(&line).unwrap()
    }

    pub fn finish(mut self) -> Output {
        let child = self.child.as_mut().unwrap();
        drop(child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(5);
        while child.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline, "stub did not finish");
            thread::sleep(Duration::from_millis(5));
        }
        let mut output = self.child.take().unwrap().wait_with_output().unwrap();
        self.stdout.read_to_end(&mut self.observed).unwrap();
        output.stdout = std::mem::take(&mut self.observed);
        output
    }
}
pub fn no_connection(mut stub: Stub, socket: &Socket) -> Output {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match socket.listener.accept() {
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {}
            Ok((stream, _)) => {
                let _ = stream.shutdown(Shutdown::Both);
                panic!("invalid startup connected to the hub");
            }
            Err(error) => panic!("listener failed: {error}"),
        }
        if stub.child.as_mut().unwrap().try_wait().unwrap().is_some() {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "invalid startup did not fail promptly"
        );
        thread::sleep(Duration::from_millis(5));
    }
    // An exited process cannot create a delayed connection.
    assert_eq!(
        socket.listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    stub.finish()
}

impl Drop for Stub {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
