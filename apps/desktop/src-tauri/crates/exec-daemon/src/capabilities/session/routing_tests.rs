//! Multi-connection routing: passive local clients never disturb the shell.
use super::*;
use crate::wire::WireCredential;
use std::sync::mpsc;

struct Shell {
    requests: mpsc::SyncSender<String>,
}

impl SessionControl for Shell {
    fn request_credential(&self, id: String, _: u64, _: i64) -> bool {
        self.requests.try_send(id).is_ok()
    }
    fn request_shell_effect(&self, id: String, _: u64, _: WireShellEffect) -> bool {
        self.requests.try_send(id).is_ok()
    }
}

struct Passive;
impl SessionControl for Passive {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        false
    }
    fn request_shell_effect(&self, _: String, _: u64, _: WireShellEffect) -> bool {
        false
    }
}

fn user() -> Option<VerifiedPrincipal> {
    Some(VerifiedPrincipal {
        user_id: "user-1".into(),
        organization_id: None,
        organization_role: None,
    })
}

fn bound_shell() -> (Arc<SessionAuthority>, mpsc::Receiver<String>) {
    let authority = SessionAuthority::new();
    let (tx, rx) = mpsc::sync_channel(4);
    authority.bind("shell".into(), user(), 5, Arc::new(Shell { requests: tx }));
    authority.mark_responder("shell");
    (authority, rx)
}

fn credential() -> Option<WireCredential> {
    Some(WireCredential {
        bearer: "ephemeral".into(),
        expires_at_ms: now_ms() + 60_000,
    })
}

fn wait_credential(authority: &Arc<SessionAuthority>) -> std::thread::JoinHandle<bool> {
    let authority = authority.clone();
    std::thread::spawn(move || {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        runtime.block_on(authority.credential()).is_ok()
    })
}

fn wait_effect(authority: &Arc<SessionAuthority>) -> std::thread::JoinHandle<bool> {
    let authority = authority.clone();
    std::thread::spawn(move || {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let effect = WireShellEffect::OpenLocalPath {
            path: "/tmp".into(),
        };
        runtime.block_on(authority.shell_effect(effect)).is_ok()
    })
}

#[test]
fn passive_unsigned_bind_keeps_in_flight_waits_alive() {
    let (authority, requests) = bound_shell();
    let credential_wait = wait_credential(&authority);
    let credential_id = requests.recv_timeout(Duration::from_secs(1)).unwrap();
    let effect_wait = wait_effect(&authority);
    let effect_id = requests.recv_timeout(Duration::from_secs(1)).unwrap();

    authority.bind("probe".into(), None, 0, Arc::new(Passive));

    authority.accept_credential("shell", credential_id, 5, credential());
    authority.accept_shell_effect("shell", effect_id, 5, WireShellEffectResult::Completed);
    assert!(credential_wait.join().unwrap(), "credential wait survived");
    assert!(effect_wait.join().unwrap(), "shell effect wait survived");
}

#[test]
fn same_principal_passive_bind_does_not_hijack_replies_or_routing() {
    let (authority, requests) = bound_shell();
    let wait = wait_credential(&authority);
    let id = requests.recv_timeout(Duration::from_secs(1)).unwrap();

    authority.bind("cli".into(), user(), 5, Arc::new(Passive));
    authority.accept_credential("cli", id.clone(), 5, credential());
    assert_eq!(
        lock(&authority.state).pending.len(),
        1,
        "wrong sender ignored"
    );
    authority.accept_credential("shell", id, 5, credential());
    assert!(wait.join().unwrap());

    let next = wait_credential(&authority);
    let routed = requests.recv_timeout(Duration::from_secs(1));
    assert!(routed.is_ok(), "requests still route to the shell");
    authority.accept_credential("shell", routed.unwrap(), 5, credential());
    assert!(next.join().unwrap());
}

#[test]
fn passive_client_cannot_strip_the_shell_principal() {
    let (authority, _requests) = bound_shell();
    let other = Some(VerifiedPrincipal {
        user_id: "user-2".into(),
        organization_id: None,
        organization_role: None,
    });
    authority.bind("cli".into(), other.clone(), 1, Arc::new(Passive));
    assert_eq!(authority.principal_for("shell"), user());
    assert_eq!(authority.principal(), user());
    authority.update("cli", 2, other);
    assert_eq!(authority.principal_for("shell"), user());
}

#[test]
fn seventeenth_bind_evicts_a_passive_connection_not_the_shell() {
    let (authority, _requests) = bound_shell();
    for index in 0..MAX_BOUND_CONNECTIONS - 1 {
        authority.bind(format!("passive-{index}"), None, 0, Arc::new(Passive));
    }
    authority.bind("late".into(), None, 0, Arc::new(Passive));
    assert_eq!(authority.principal_for("shell"), user());
    assert!(authority.is_native_connection("shell"));
    assert!(
        !authority.is_native_connection("passive-0"),
        "oldest passive evicted"
    );
    assert!(authority.is_native_connection("late"));
    assert_eq!(
        lock(&authority.state).connections.len(),
        MAX_BOUND_CONNECTIONS
    );
}

#[test]
fn a_shell_that_declares_itself_outranks_a_passive_client_with_the_same_account() {
    let authority = SessionAuthority::new();
    let (tx, requests) = mpsc::sync_channel(4);
    authority.bind("shell".into(), user(), 5, Arc::new(Shell { requests: tx }));
    authority.bind("cli".into(), user(), 5, Arc::new(Passive));
    // Both are passive: the newest signed-in connection is the fallback route.
    assert_eq!(
        lock(&authority.state).active().unwrap().connection_id,
        "cli"
    );

    authority.mark_responder("shell");
    assert_eq!(
        lock(&authority.state).active().unwrap().connection_id,
        "shell"
    );
    let wait = wait_credential(&authority);
    let id = requests.recv_timeout(Duration::from_secs(1)).unwrap();
    authority.accept_credential("shell", id, 5, credential());
    assert!(wait.join().unwrap());
    authority.mark_responder("unknown-connection");
}
