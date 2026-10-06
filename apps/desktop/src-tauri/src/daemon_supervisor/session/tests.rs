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
    assert_eq!(session.epoch, 0);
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
