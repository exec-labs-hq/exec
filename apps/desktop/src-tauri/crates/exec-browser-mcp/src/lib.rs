//! Stdio MCP adapter for the app-owned browser endpoint.
//!
//! The bearer stays in this process environment. Its stdout contains only MCP
//! responses, so a terminal agent never receives a credential through protocol
//! output or diagnostics.

use std::io::{self, BufRead, Read, Write};
use std::time::Duration;

use reqwest::blocking::Client;
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE};
use serde_json::{json, Value};
use url::Url;

const URL_ENV: &str = "EXEC_BROWSER_MCP_URL";
const TOKEN_ENV: &str = "EXEC_BROWSER_MCP_TOKEN";
const MAX_MESSAGE_BYTES: usize = 1_048_576;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);

pub struct BridgeConfig {
    endpoint: Url,
    token: String,
}

#[derive(Clone, Copy)]
pub struct BridgeError;

impl std::fmt::Display for BridgeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("unavailable")
    }
}

impl std::fmt::Debug for BridgeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("BridgeError")
    }
}

impl std::error::Error for BridgeError {}

impl BridgeConfig {
    pub fn from_environment() -> Result<Self, BridgeError> {
        let url = std::env::var(URL_ENV).map_err(|_| BridgeError)?;
        let token = std::env::var(TOKEN_ENV).map_err(|_| BridgeError)?;
        Self::from_values(&url, &token)
    }

    fn from_values(url: &str, token: &str) -> Result<Self, BridgeError> {
        let endpoint = Url::parse(url.trim()).map_err(|_| BridgeError)?;
        let valid_endpoint = endpoint.scheme() == "http"
            && endpoint.host_str() == Some("127.0.0.1")
            && endpoint.port().is_some()
            && endpoint.path() == "/mcp"
            && endpoint.username().is_empty()
            && endpoint.password().is_none()
            && endpoint.query().is_none()
            && endpoint.fragment().is_none();
        let valid_token = !token.is_empty()
            && token.len() <= 256
            && token.bytes().all(|byte| byte.is_ascii_graphic());
        if !valid_endpoint || !valid_token {
            return Err(BridgeError);
        }
        Ok(Self {
            endpoint,
            token: token.to_owned(),
        })
    }
}

pub fn run() -> Result<(), BridgeError> {
    let config = BridgeConfig::from_environment()?;
    let stdin = io::stdin();
    let stdout = io::stdout();
    bridge(&config, stdin.lock(), stdout.lock())
}

fn bridge<R: BufRead, W: Write>(
    config: &BridgeConfig,
    mut input: R,
    mut output: W,
) -> Result<(), BridgeError> {
    let client = Client::builder()
        .connect_timeout(REQUEST_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| BridgeError)?;
    let mut message = Vec::new();
    loop {
        match read_message(&mut input, &mut message)? {
            StdioMessage::Eof => return Ok(()),
            StdioMessage::TooLarge => {
                write_error(&mut output, None)?;
                continue;
            }
            StdioMessage::Message => {}
        }
        let message = message.trim_ascii_end();
        if message.is_empty() {
            continue;
        }
        match forward(&client, config, message) {
            Ok(Some(response)) => write_response(&mut output, &response)?,
            Ok(None) => {}
            Err(_) => write_error(&mut output, request_id(message))?,
        }
    }
}

enum StdioMessage {
    Message,
    TooLarge,
    Eof,
}

/// Read one newline-delimited request without retaining an unbounded line.
///
/// Stdio is controlled by an external agent. A missing newline must consume and
/// discard input incrementally instead of letting `read_until` allocate until
/// the process runs out of memory.
fn read_message(
    input: &mut impl BufRead,
    message: &mut Vec<u8>,
) -> Result<StdioMessage, BridgeError> {
    message.clear();
    let mut too_large = false;
    loop {
        let (consumed, complete) = {
            let available = input.fill_buf().map_err(|_| BridgeError)?;
            if available.is_empty() {
                return Ok(if too_large {
                    StdioMessage::TooLarge
                } else if message.is_empty() {
                    StdioMessage::Eof
                } else {
                    StdioMessage::Message
                });
            }
            let complete = available.iter().position(|byte| *byte == b'\n');
            let consumed = complete.map_or(available.len(), |index| index + 1);
            if !too_large && message.len().saturating_add(consumed) <= MAX_MESSAGE_BYTES {
                message.extend_from_slice(&available[..consumed]);
            } else {
                too_large = true;
            }
            (consumed, complete.is_some())
        };
        input.consume(consumed);
        if complete {
            return Ok(if too_large {
                StdioMessage::TooLarge
            } else {
                StdioMessage::Message
            });
        }
    }
}

fn forward(
    client: &Client,
    config: &BridgeConfig,
    message: &[u8],
) -> Result<Option<Vec<u8>>, BridgeError> {
    let mut response = client
        .post(config.endpoint.clone())
        .header(CONTENT_TYPE, "application/json")
        .header(AUTHORIZATION, format!("Bearer {}", config.token))
        .body(message.to_vec())
        .send()
        .map_err(|_| BridgeError)?;
    let mut body = Vec::new();
    response
        .by_ref()
        .take((MAX_MESSAGE_BYTES + 1) as u64)
        .read_to_end(&mut body)
        .map_err(|_| BridgeError)?;
    if body.len() > MAX_MESSAGE_BYTES || contains(&body, config.token.as_bytes()) {
        return Err(BridgeError);
    }
    Ok((!body.is_empty()).then_some(body))
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty()
        && haystack
            .windows(needle.len())
            .any(|window| window == needle)
}

fn request_id(message: &[u8]) -> Option<Value> {
    serde_json::from_slice::<Value>(message)
        .ok()
        .and_then(|value| value.get("id").cloned())
}

fn write_response(output: &mut impl Write, response: &[u8]) -> Result<(), BridgeError> {
    output.write_all(response).map_err(|_| BridgeError)?;
    output.write_all(b"\n").map_err(|_| BridgeError)?;
    output.flush().map_err(|_| BridgeError)
}

fn write_error(output: &mut impl Write, id: Option<Value>) -> Result<(), BridgeError> {
    let response = json!({
        "jsonrpc": "2.0",
        "id": id.unwrap_or(Value::Null),
        "error": { "code": -32000, "message": "The built-in browser is unavailable." }
    });
    let bytes = serde_json::to_vec(&response).map_err(|_| BridgeError)?;
    write_response(output, &bytes)
}

#[cfg(test)]
#[path = "bridge_tests.rs"]
mod tests;
