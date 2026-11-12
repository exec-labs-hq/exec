//! Live-socket proof of the native session rules: who is the shell, and that
//! a late update from an older epoch can never replace a newer account.

use std::sync::Arc;

use serde_json::json;

use super::support::LiveDaemon;
use crate::client::{
    connect_with, ConnectionOptions, CredentialResponder, CredentialResult, DaemonClient,
};
use crate::wire::WirePrincipal;

struct NoCredential;
impl CredentialResponder for NoCredential {
    fn credential(&self, _: i64) -> CredentialResult {
        CredentialResult::Unavailable
    }
}

fn principal(organization: Option<&str>) -> WirePrincipal {
    WirePrincipal {
        user_id: "user-1".into(),
        user: None,
        organization_id: organization.map(str::to_owned),
        organization_role: None,
    }
}

/// Frames on one socket are handled in order, so a finished call proves every
/// earlier one-way frame (session updates, declarations) was already applied.
fn barrier(client: &DaemonClient, key: &str) {
    client
        .call("loop_list", json!({}), key, 5_000)
        .expect("barrier call");
}

#[test]
fn only_a_client_with_responders_declares_itself_the_native_shell() {
    let env = LiveDaemon::boot();
    let plain = env.connect("user-1");
    let shell = connect_with(
        env.socket_path(),
        env.token(),
        ConnectionOptions {
            // Same account as `env.connect`, so neither client strips the other.
            principal: Some(principal(None)),
            session_epoch: 1,
            credential_responder: Some(Arc::new(NoCredential)),
            shell_effect_responder: None,
            tool_provider: None,
        },
    )
    .expect("connect shell");
    barrier(&plain, "plain-barrier");
    barrier(&shell, "shell-barrier");

    assert_eq!(
        env.services.session.responder_ids(),
        vec![shell.connection_id().to_owned()],
        "the plain client must stay passive"
    );
}

#[test]
fn a_stale_epoch_update_cannot_replace_a_newer_account_over_a_live_socket() {
    let env = LiveDaemon::boot();
    let client = env.connect("user-1");
    client
        .update_session(1, Some(principal(Some("org-a"))))
        .unwrap();
    client
        .update_session(2, Some(principal(Some("org-b"))))
        .unwrap();
    // The race from the review: a replay built from an older snapshot arrives late.
    client
        .update_session(1, Some(principal(Some("org-a"))))
        .unwrap();
    barrier(&client, "stale-barrier");

    let active = env.services.session.principal().expect("signed in");
    assert_eq!(active.organization_id.as_deref(), Some("org-b"));
}

#[test]
fn the_responder_declaration_is_its_own_frame_so_an_older_execd_ignores_it() {
    // Pinned: adding a field to `Auth` instead would make an older execd refuse the handshake.
    let frame = serde_json::to_value(crate::wire::ClientTransportFrame::ShellResponder).unwrap();
    assert_eq!(frame, json!({ "t": "shell_responder" }));
}
