//! The private hello exchange, completed before any MCP line is sent.
use crate::external::ExternalMode;
use crate::link::Refusal;
use crate::mode::RelayMode;
use exec_mcp_protocol::external::ExternalRequest;
use exec_mcp_protocol::framing::{write_line, Line, LineReader};
use exec_mcp_protocol::hello::{HelloFrame, PrincipalRestriction, HELLO_VERSION};
use exec_mcp_protocol::limits::{HELLO_TIMEOUT, WRITE_TIMEOUT};
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use std::io::BufReader;
use std::os::unix::net::UnixStream;

fn scope_refusal() -> Refusal {
    Refusal::Rejected(ToolError::new(
        ErrorCode::NotAllowed,
        RelayMode::access_error(),
    ))
}

/// The hello this process sends, from its environment.
///
/// The token is the conversation capability Exec started this agent with. It
/// is read here and sent once, in the hello, and nowhere else.
fn hello_from(
    env: &dyn Fn(&str) -> Option<String>,
    cwd: impl Fn() -> Option<String>,
    mode: &RelayMode,
) -> HelloFrame {
    let set = |name: &str| env(name).filter(|value| !value.trim().is_empty());
    HelloFrame::Hello {
        v: HELLO_VERSION,
        token: match mode {
            RelayMode::Ordinary => set("EXEC_MCP_TOKEN"),
            RelayMode::CanvasOnly { token } => Some(token.clone()),
            RelayMode::External(_) => None,
        },
        external: None,
        required_principal: mode.canvas_only().then_some(PrincipalRestriction::Canvas),
        client: Some(concat!("exec-mcp/", env!("CARGO_PKG_VERSION")).to_owned()),
        project_id: set("EXEC_PROJECT_ID").or_else(|| set("EXEC_MCP_PROJECT_ID")),
        workspace_path: set("EXEC_WORKSPACE_PATH")
            .or_else(|| set("EXEC_MCP_WORKSPACE_PATH"))
            .or_else(cwd),
        harness_id: set("EXEC_HARNESS_ID"),
    }
}

pub(crate) fn handshake(
    stream: &UnixStream,
    input: &mut BufReader<UnixStream>,
    lines: &mut LineReader,
    mode: &RelayMode,
) -> Result<(), Refusal> {
    let unreachable = |_| Refusal::Unreachable;
    stream
        .set_write_timeout(Some(WRITE_TIMEOUT))
        .map_err(unreachable)?;
    stream
        .set_read_timeout(Some(HELLO_TIMEOUT))
        .map_err(unreachable)?;
    let hello = match mode {
        RelayMode::External(external) => external_hello(external)?,
        _ => hello_from(
            &|name| std::env::var(name).ok(),
            || {
                std::env::current_dir()
                    .ok()
                    .and_then(|path| path.to_str().map(String::from))
            },
            mode,
        ),
    };
    write_line(&mut &*stream, &hello).map_err(unreachable)?;
    let Line::Message(reply) = lines.read(input).map_err(unreachable)? else {
        return Err(Refusal::Unreachable);
    };
    if let RelayMode::External(_) = mode {
        return external_welcome(&reply);
    }
    match serde_json::from_slice::<HelloFrame>(&reply) {
        Ok(HelloFrame::Welcome {
            v: HELLO_VERSION,
            principal,
        }) if !mode.canvas_only() || principal == Some(PrincipalRestriction::Canvas) => Ok(()),
        Ok(HelloFrame::Welcome { .. }) if mode.canvas_only() => Err(scope_refusal()),
        Ok(HelloFrame::Rejected { code, message }) => {
            Err(Refusal::Rejected(ToolError::new(code, message)))
        }
        _ if mode.canvas_only() => Err(scope_refusal()),
        _ => Err(Refusal::Unreachable),
    }
}

/// The explicit external Hello. No ambient environment or cwd is consulted.
fn external_hello(mode: &ExternalMode) -> Result<HelloFrame, Refusal> {
    let secret = mode
        .credential()
        .map_err(|failure| Refusal::Rejected(failure.tool_error()))?;
    let args = &mode.args;
    Ok(HelloFrame::Hello {
        v: HELLO_VERSION,
        token: Some(secret),
        required_principal: Some(PrincipalRestriction::External),
        client: Some(concat!("exec-mcp/", env!("CARGO_PKG_VERSION")).to_owned()),
        project_id: None,
        workspace_path: None,
        harness_id: None,
        external: Some(ExternalRequest {
            connection_id: args.connection_id.clone(),
            workspace_path: args.workspace_path.clone(),
            toolsets: args.toolsets.clone(),
            read_only: args.read_only,
        }),
    })
}

/// Only a Welcome that explicitly names the External principal admits the relay; an older hub
/// that ignored the external fields, or anything else, is denied.
fn external_welcome(reply: &[u8]) -> Result<(), Refusal> {
    match serde_json::from_slice::<HelloFrame>(reply) {
        Ok(HelloFrame::Welcome {
            v: HELLO_VERSION,
            principal: Some(PrincipalRestriction::External),
        }) => Ok(()),
        Ok(HelloFrame::Rejected { code, message }) => {
            Err(Refusal::Rejected(ToolError::new(code, message)))
        }
        _ => Err(Refusal::Rejected(ToolError::new(
            ErrorCode::NotAllowed,
            "Exec could not confirm this connection. Update Exec and reconnect.",
        ))),
    }
}

#[cfg(test)]
mod hello_tests {
    use super::{hello_from, HelloFrame};
    use crate::mode::RelayMode;

    fn token_of(hello: HelloFrame) -> Option<String> {
        match hello {
            HelloFrame::Hello { token, .. } => token,
            _ => unreachable!(),
        }
    }

    #[test]
    fn the_capability_in_the_environment_is_sent_in_the_hello() {
        let env = |name: &str| (name == "EXEC_MCP_TOKEN").then(|| "secret".to_string());
        assert_eq!(
            token_of(hello_from(&env, || None, &RelayMode::Ordinary)).as_deref(),
            Some("secret")
        );
    }

    #[test]
    fn no_capability_or_a_blank_one_sends_no_token() {
        assert_eq!(
            token_of(hello_from(&|_| None, || None, &RelayMode::Ordinary)),
            None
        );
        assert_eq!(
            token_of(hello_from(
                &|_| Some("  ".into()),
                || None,
                &RelayMode::Ordinary
            )),
            None
        );
    }
}
