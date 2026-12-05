use crate::external::{CredentialFailure, CredentialStore, ExternalArgs, ExternalMode};
use crate::handshake::handshake;
use crate::link::Refusal;
use crate::mode::RelayMode;
use exec_mcp_protocol::framing::LineReader;
use exec_mcp_protocol::hello::{HelloFrame, PrincipalRestriction};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::Arc;

struct Store(Option<&'static str>);
impl CredentialStore for Store {
    fn read(&self, id: &str) -> Result<String, CredentialFailure> {
        assert_eq!(id, "conn_1");
        self.0.map(str::to_owned).ok_or(CredentialFailure::Missing)
    }
}

fn mode(secret: Option<&'static str>) -> RelayMode {
    let args = ExternalArgs {
        connection_id: "conn_1".into(),
        workspace_path: "/tmp/w".into(),
        toolsets: vec!["browser".into()],
        read_only: true,
    };
    RelayMode::External(ExternalMode::new(args, Arc::new(Store(secret))))
}

/// Run the relay side against a fake hub that answers `reply`; return the hello it saw.
fn exchange(mode: &RelayMode, reply: &'static str) -> (Result<(), Refusal>, Option<HelloFrame>) {
    let (relay_end, hub_end) = UnixStream::pair().unwrap();
    let hub = std::thread::spawn(move || {
        let mut reader = BufReader::new(hub_end.try_clone().unwrap());
        let mut line = String::new();
        let seen = (reader.read_line(&mut line).unwrap() > 0)
            .then(|| serde_json::from_str(&line).unwrap());
        (&hub_end).write_all(reply.as_bytes()).unwrap();
        seen
    });
    let mut input = BufReader::new(relay_end.try_clone().unwrap());
    let result = handshake(
        &relay_end,
        &mut input,
        &mut LineReader::default(),
        mode,
        std::time::Instant::now() + exec_mcp_protocol::limits::HELLO_TIMEOUT,
    );
    let _ = relay_end.shutdown(std::net::Shutdown::Both);
    (result, hub.join().unwrap())
}

#[test]
fn explicit_hello_carries_secret_and_request_and_needs_external_welcome() {
    let welcome = "{\"t\":\"welcome\",\"v\":1,\"principal\":\"external\"}\n";
    let (result, hello) = exchange(&mode(Some("s3cret")), welcome);
    assert!(result.is_ok());
    let Some(HelloFrame::Hello {
        token,
        required_principal,
        external,
        project_id,
        workspace_path,
        harness_id,
        ..
    }) = hello
    else {
        panic!("no hello")
    };
    assert_eq!(token.as_deref(), Some("s3cret"));
    assert_eq!(required_principal, Some(PrincipalRestriction::External));
    assert!(project_id.is_none() && workspace_path.is_none() && harness_id.is_none());
    let external = external.unwrap();
    assert_eq!(external.connection_id, "conn_1");
    assert_eq!(external.toolsets, ["browser"]);
    assert!(external.read_only);
}

#[test]
fn a_welcome_without_external_proof_is_denied() {
    for reply in [
        "{\"t\":\"welcome\",\"v\":1}\n",
        "{\"t\":\"welcome\",\"v\":1,\"principal\":\"canvas\"}\n",
        "not json\n",
    ] {
        let (result, _) = exchange(&mode(Some("s3cret")), reply);
        assert!(matches!(result, Err(Refusal::Rejected(_))), "{reply}");
    }
}

#[test]
fn a_missing_credential_sends_nothing() {
    let (result, hello) = exchange(&mode(None), "");
    assert!(matches!(result, Err(Refusal::Rejected(_))));
    assert!(hello.is_none());
}
