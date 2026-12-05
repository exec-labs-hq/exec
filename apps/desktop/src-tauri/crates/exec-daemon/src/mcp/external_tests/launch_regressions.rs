use super::*;

#[test]
fn launch_regression_hub_classifies_a_saved_grant_without_native_session() {
    let f = Fixture::new(&["canvas"]);
    assert!(matches!(f.hello(), HelloFrame::Welcome { .. }));
    f.native.unbind("native");
    assert!(matches!(
        f.hello(),
        HelloFrame::Rejected {
            code: ErrorCode::ExecUnavailable,
            ..
        },
    ));
    assert_eq!(
        f.store
            .mcp_client_active_session_count(&f.request.connection_id, f.now)
            .unwrap(),
        0
    );
    f.store
        .mcp_client_revoke("u", &f.request.connection_id, f.now)
        .unwrap();
    assert!(matches!(
        f.hello(),
        HelloFrame::Rejected {
            code: ErrorCode::NotAllowed,
            ..
        },
    ));
}

#[test]
fn launch_regression_hub_refuses_an_expired_or_unknown_saved_grant() {
    let mut f = Fixture::new(&["canvas"]);
    f.native.unbind("native");
    f.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE mcp_clients SET expires_at_ms=? WHERE connection_id=?",
            rusqlite::params![f.now - 1, f.request.connection_id],
        )
        .unwrap();
    assert!(matches!(
        f.hello(),
        HelloFrame::Rejected {
            code: ErrorCode::NotAllowed,
            ..
        },
    ));
    f.request.connection_id = "mcp_never_approved".into();
    assert!(matches!(
        f.hello(),
        HelloFrame::Rejected {
            code: ErrorCode::NotAllowed,
            ..
        },
    ));
}

use exec_mcp_hub::{CapabilityAuthority, ConversationScope, ExternalScope, Hub, Principal};
use exec_mcp_protocol::hello::{HelloFrame, PrincipalRestriction, HELLO_VERSION};
use exec_mcp_protocol::tool::ErrorCode;
use std::io::{BufRead, BufReader};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::time::Duration;

struct TestAuthority(Arc<ExternalAuthority>);
impl CapabilityAuthority for TestAuthority {
    fn verify_external(&self, request: &ExternalRequest, token: &str) -> Option<ExternalScope> {
        self.0.verify(request, token)
    }
    fn awaiting_external_native(&self, request: &ExternalRequest, token: &str) -> bool {
        self.0.awaiting_native(request, token)
    }
    fn still_valid_external(&self, scope: &ExternalScope) -> bool {
        self.0.valid(scope)
    }
    fn session_ended_external(&self, scope: &ExternalScope) {
        self.0.ended(scope);
    }
    fn verify(&self, _: &str) -> Option<ConversationScope> {
        None
    }
    fn still_valid(&self, _: &ConversationScope) -> bool {
        false
    }
    fn permits_loop_run(&self, _: &ConversationScope) -> bool {
        false
    }
}

impl Fixture {
    fn hello(&self) -> HelloFrame {
        let hub = Hub::new();
        hub.set_authority(Arc::new(TestAuthority(self.authority.clone())));
        let (mut client, server) = UnixStream::pair().unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let read = server.try_clone().unwrap();
        let close = server.try_clone().unwrap();
        let worker = std::thread::spawn(move || {
            hub.serve(
                read,
                server,
                move || {
                    let _ = close.shutdown(Shutdown::Both);
                },
                Principal::LocalUser,
                &|| false,
            )
        });
        exec_mcp_protocol::framing::write_line(
            &mut client,
            &HelloFrame::Hello {
                v: HELLO_VERSION,
                token: Some("secret".into()),
                required_principal: Some(PrincipalRestriction::External),
                external: Some(self.request.clone()),
                client: None,
                project_id: None,
                workspace_path: None,
                harness_id: None,
            },
        )
        .unwrap();
        let mut line = String::new();
        BufReader::new(&client).read_line(&mut line).unwrap();
        drop(client);
        worker.join().unwrap().unwrap();
        serde_json::from_str(&line).unwrap()
    }
}

#[test]
fn launch_regression_cold_start_checks_approval_then_admits_the_external_principal() {
    let fixture = Fixture::with_storage(&["canvas"], true);
    fixture.native.unbind("native");
    let args = vec![
        fixture
            ._root
            .path()
            .canonicalize()
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned(),
        fixture.request.connection_id.clone(),
        fixture.request.workspace_path.clone(),
        "canvas".to_owned(),
        "0".to_owned(),
    ];
    assert!(super::super::launch_check::verified(&args, &b"secret"[..]));
    assert!(!super::super::launch_check::verified(&args, &b"wrong"[..]));
    assert_eq!(
        fixture
            .store
            .mcp_client_active_session_count(&fixture.request.connection_id, fixture.now)
            .unwrap(),
        0
    );

    fixture.native.bind(
        "restored-native".into(),
        Some(VerifiedPrincipal {
            user_id: "u".into(),
        }),
        2,
        Arc::new(Control),
    );
    assert!(matches!(
        fixture.hello(),
        HelloFrame::Welcome {
            principal: Some(PrincipalRestriction::External),
            ..
        },
    ));
    fixture.native.unbind("restored-native");

    fixture
        .store
        .mcp_client_revoke("u", &fixture.request.connection_id, fixture.now)
        .unwrap();
    assert!(!super::super::launch_check::verified(&args, &b"secret"[..]));
    assert!(matches!(
        fixture.hello(),
        HelloFrame::Rejected {
            code: ErrorCode::NotAllowed,
            ..
        },
    ));
}
