use super::*;

#[test]
fn failed_welcome_retires_allocated_external_scope() {
    let (hub, authority, _) = setup();
    let mut peer = Peer::fail_welcome(hub);
    peer.send(hello(false));
    assert!(peer.settled().is_err());
    assert_eq!(authority.ended.load(Ordering::Acquire), 1);
}

#[test]
fn durable_revoke_retires_root_and_child_native_sessions_once_before_reply() {
    let (hub, authority, catalog) = setup();
    let mut root = Peer::connect(hub.clone(), Principal::LocalUser);
    root.send(hello(false));
    root.receive();
    root.request(1, "tools/list");
    let mut child = Peer::connect(hub.clone(), Principal::LocalUser);
    child.send(json!({"t":"hello","v":1,"token":"child-secret"}));
    child.receive();
    child.request(1, "tools/list");
    let owner = scope().session_id;
    assert_eq!(
        hub.registry()
            .session_metadata(&owner)
            .unwrap()
            .external_owner,
        Some(owner.clone())
    );
    authority.live.store(false, Ordering::Release);
    hub.retire_external_session(&owner);
    assert_eq!(catalog.retired.lock().unwrap().len(), 2);
    hub.retire_external_session(&owner);
    root.finish().unwrap();
    child.finish().unwrap();
    assert_eq!(catalog.retired.lock().unwrap().len(), 2);
}

#[test]
fn refused_external_app_is_told_to_reconnect_not_to_restart_an_exec_agent() {
    for mutation in ["unknown", "missing-token", "revoked"] {
        let (hub, authority, _) = setup();
        let mut peer = Peer::connect(hub, Principal::LocalUser);
        let mut value = hello(false);
        match mutation {
            "unknown" => value["token"] = json!("unknown"),
            "missing-token" => {
                value.as_object_mut().unwrap().remove("token");
            }
            _ => authority.live.store(false, Ordering::Release),
        }
        peer.send(value);
        let reply = peer.receive();
        assert_eq!(reply["code"], "not_allowed", "{mutation}");
        let message = reply["message"].as_str().unwrap();
        assert!(message.contains("Reconnect"), "{mutation}: {message}");
        assert!(
            !message.contains("Restart the agent"),
            "{mutation}: {message}"
        );
        peer.finish().unwrap();
    }
}
