use super::*;

fn principal(user: &str, organization: &str) -> Option<WirePrincipal> {
    Some(WirePrincipal {
        user_id: user.into(),
        user: None,
        organization_id: Some(organization.into()),
        organization_role: Some("org:member".into()),
    })
}

#[test]
fn restored_account_publication_succeeds_before_the_daemon_is_connected() {
    let mut session = PublishedSession::new(None);
    let result = session.publish_with(principal("user-1", "org-1"), |_| Ok(()), |_, _| None);
    assert!(
        result.is_ok(),
        "durable login must not depend on daemon readiness"
    );
    assert_eq!(session.principal.as_ref().unwrap().user_id, "user-1");
}

#[test]
fn repeated_token_sync_preserves_the_account_identity_epoch() {
    let mut session = PublishedSession::new(None);
    let publish = |session: &mut PublishedSession, user: &str, org: &str| {
        session
            .publish_with(principal(user, org), |_| Ok(()), |_, _| Some(Ok(())))
            .unwrap();
    };
    publish(&mut session, "user-1", "org-1");
    let original = session.epoch;
    publish(&mut session, "user-1", "org-1");
    assert_eq!(
        session.epoch, original,
        "token replacement preserves request authority"
    );
    publish(&mut session, "user-1", "org-2");
    assert!(
        session.epoch > original,
        "workspace changes invalidate old requests"
    );
}

#[test]
fn logout_replaces_the_principal_that_will_be_replayed_on_connection() {
    let mut session = PublishedSession::new(None);
    let _ = session.publish_with(principal("user-1", "org-1"), |_| Ok(()), |_, _| None);
    let signed_in_epoch = session.epoch;
    let _ = session.publish_with(None, |_| Ok(()), |_, _| None);
    assert!(session.principal.is_none());
    assert!(session.epoch > signed_in_epoch);
}

#[test]
fn disconnected_delivery_keeps_the_latest_successfully_persisted_principal() {
    let mut session = PublishedSession::new(None);
    session
        .publish_with(
            principal("user-1", "org-1"),
            |_| Ok(()),
            |_, _| Some(Err(engine_unavailable())),
        )
        .expect("local restoration succeeds despite a lost daemon connection");
    assert_eq!(session.principal.as_ref().unwrap().user_id, "user-1");
    session
        .publish_with(principal("user-2", "org-2"), |_| Ok(()), |_, _| None)
        .unwrap();
    assert_eq!(session.principal.as_ref().unwrap().user_id, "user-2");
    assert_eq!(session.epoch, 2);
}

#[test]
fn failed_durable_publication_preserves_the_prior_replay_state() {
    let mut session = PublishedSession::new(principal("user-1", "org-1"));
    let result = session.publish_with(
        principal("user-2", "org-2"),
        |_| Err(engine_unavailable()),
        |_, _| panic!("failed durable publication cannot reach the daemon"),
    );
    assert!(result.is_err());
    assert_eq!(session.principal.as_ref().unwrap().user_id, "user-1");
    assert_eq!(session.epoch, 1);
}

#[test]
fn failed_logout_storage_still_fences_cached_and_connected_authority() {
    let mut session = PublishedSession::new(principal("user-1", "org-1"));
    let mut delivered = None;
    let result = session.publish_with(
        None,
        |_| Err(engine_unavailable()),
        |epoch, principal| {
            delivered = Some((epoch, principal));
            Some(Ok(()))
        },
    );
    assert!(result.is_err(), "durable logout failure must be reported");
    assert!(
        session.principal.is_none(),
        "a reconnect must stay signed out"
    );
    let (epoch, principal) = delivered.expect("live authority must also be cleared");
    assert!(epoch > 0 && principal.is_none());
}

#[test]
fn unauthorized_channel_replays_published_session_over_real_unix_socket_and_recovers_call() {
    let base = std::env::temp_dir().canonicalize().unwrap();
    let dir = base.join(format!("exec-sup-replay-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let daemon = exec_daemon::boot::boot(&dir).expect("boot daemon");
    let socket_path = daemon.socket_path.clone();
    let token = daemon.token.value().to_owned();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','u1@exec.test',1,1)",
            [],
        )
        .unwrap();

    let shutdown = exec_daemon::supervise::Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let server = std::thread::spawn(move || {
        exec_daemon::transport::local::serve(daemon, serve_shutdown).expect("serve");
    });
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while std::os::unix::net::UnixStream::connect(&socket_path).is_err() {
        assert!(std::time::Instant::now() < deadline, "socket never bound");
        std::thread::sleep(std::time::Duration::from_millis(10));
    }

    // Connect without an active principal to simulate a daemon channel whose session was lost.
    let client = exec_daemon::client::connect_with(
        &socket_path,
        &token,
        exec_daemon::client::ConnectionOptions {
            principal: None,
            session_epoch: 0,
            credential_responder: None,
            shell_effect_responder: None,
            tool_provider: None,
        },
    )
    .expect("connect");
    let signed_out_session = PublishedSession::new(None);
    let unrecovered = call_client_with_session_replay(
        &client,
        "loop_list",
        serde_json::json!({}),
        "k-signed-out",
        5_000,
        |client| {
            signed_out_session.principal.clone().is_some_and(|p| {
                client
                    .update_session(signed_out_session.epoch, Some(p))
                    .is_ok()
            })
        },
    );
    assert!(
        matches!(
            unrecovered,
            Err(exec_daemon::client::DaemonClientError::Operation(err))
                if err.code == exec_protocol::TerminalErrorCode::Unauthorized
        ),
        "genuinely signed-out shell must never fabricate a session replay"
    );

    // With a signed-in PublishedSession, the call replays update_session over the socket and succeeds.
    let mut signed_in_session = PublishedSession::new(None);
    let _ = signed_in_session.publish_with(
        principal("user-1", "org-1"),
        |user_id| {
            exec_daemon::accounts::publish_native_account(&dir, user_id)
                .map_err(|_| engine_unavailable())
        },
        |_, _| None,
    );
    let recovered = call_client_with_session_replay(
        &client,
        "loop_list",
        serde_json::json!({}),
        "k-signed-in",
        5_000,
        |client| {
            signed_in_session.principal.clone().is_some_and(|p| {
                client
                    .update_session(signed_in_session.epoch, Some(p))
                    .is_ok()
            })
        },
    )
    .expect("session replay over live socket must recover loop_list transparently");
    assert_eq!(recovered, serde_json::json!([]));

    drop(client);
    shutdown.request();
    server.join().unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn account_switch_advances_the_restored_epoch_so_a_stale_replay_is_rejected() {
    let mut session = PublishedSession::new(principal("user-a", "org-1"));
    assert_eq!(session.epoch, 1, "a restored identity starts at epoch 1");
    let stale = (session.epoch, session.principal.clone());
    session
        .publish_with(principal("user-b", "org-1"), |_| Ok(()), |_, _| None)
        .unwrap();
    assert_eq!(session.epoch, 2);
    // The daemon accepts an update only when `epoch >= bound epoch`.
    assert!(stale.0 < session.epoch, "stale (1, A) cannot overwrite B");
}

#[test]
fn only_the_local_signed_out_gate_is_replayable() {
    use exec_domain::reliability::ServiceError;
    let terminal = |code: &str| {
        exec_daemon::protocol_io::service_error_to_terminal(&ServiceError::new(code, "x", false))
    };
    assert!(is_local_signed_out(&terminal("signed_out")));
    assert!(!is_local_signed_out(&terminal("unauthorized")));
    assert!(!is_local_signed_out(&terminal("forbidden")));
    assert!(!is_local_signed_out(&terminal("cloud_unavailable")));
}
