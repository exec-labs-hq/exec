//! A JSON-RPC client of `mcp.sock`, as an agent's `exec-mcp` process is.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

pub(super) struct McpAgentClient {
    output: UnixStream,
    input: BufReader<UnixStream>,
    next_id: u64,
    pub(super) instructions: String,
}

impl McpAgentClient {
    pub(super) fn connect(socket: &Path, token: &str) -> Self {
        let output = UnixStream::connect(socket).expect("mcp.sock accepts");
        output
            .set_read_timeout(Some(Duration::from_secs(20)))
            .unwrap();
        let mut client = Self {
            input: BufReader::new(output.try_clone().unwrap()),
            output,
            next_id: 0,
            instructions: String::new(),
        };
        client.write(json!({"t":"hello","v":1,"token":token}));
        assert_eq!(client.read()["t"], "welcome");
        let init = client.request("initialize", json!({"protocolVersion":"2025-06-18"}));
        client.instructions = init["result"]["instructions"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        client
    }

    fn write(&mut self, message: Value) {
        let mut line = serde_json::to_vec(&message).unwrap();
        line.push(b'\n');
        self.output.write_all(&line).unwrap();
    }

    fn read(&mut self) -> Value {
        let mut line = String::new();
        self.input.read_line(&mut line).unwrap();
        serde_json::from_str(&line).expect("one JSON line")
    }

    pub(super) fn request(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        let id = self.next_id;
        self.write(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}));
        loop {
            let message = self.read();
            if message["id"] == id {
                return message;
            }
        }
    }

    /// Send a call and walk away without reading the reply, as a dropped connection does.
    pub(super) fn fire(mut self, tool: &str, arguments: Value) {
        self.next_id += 1;
        let id = self.next_id;
        self.write(json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":tool,"arguments":arguments}}));
    }

    /// The tool's structured reply, success or refusal.
    pub(super) fn call(&mut self, tool: &str, arguments: Value) -> Value {
        let reply = self.request("tools/call", json!({"name":tool,"arguments":arguments}));
        reply["result"]["structuredContent"].clone()
    }

    pub(super) fn tool_names(&mut self) -> Vec<String> {
        let reply = self.request("tools/list", json!({}));
        reply["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_owned())
            .collect()
    }
}

pub(super) fn refusal_code(reply: &Value) -> String {
    reply["details"]["code"]
        .as_str()
        .or_else(|| reply["code"].as_str())
        .unwrap_or_default()
        .to_owned()
}
