use super::*;

#[test]
fn one_live_terminal_holds_a_provider_session() {
    let leases = SessionLeases::new();
    let live = |holder: &str| holder == "pty-1";
    assert!(leases
        .claim("user-1", "antigravity", "abc", "pty-1", &live)
        .is_ok());
    // A second terminal cannot start the same session while the first runs.
    assert_eq!(
        leases.claim("user-1", "antigravity", "abc", "pty-2", &live),
        Err("pty-1".into())
    );
    // The same holder retrying is not a conflict with itself.
    assert!(leases
        .claim("user-1", "antigravity", "abc", "pty-1", &live)
        .is_ok());
    // Another account's session of the same id is unrelated.
    assert!(leases
        .claim("user-2", "antigravity", "abc", "pty-9", &live)
        .is_ok());
}

#[test]
fn a_dead_holder_never_blocks_a_session_forever() {
    let leases = SessionLeases::new();
    let live_now = |holder: &str| holder == "pty-1";
    assert!(leases
        .claim("user-1", "antigravity", "abc", "pty-1", &live_now)
        .is_ok());
    // The process is gone and nothing released the lease: a crash, an app
    // exit, a teardown path that forgot. Liveness is the authority.
    let nothing_live = |_: &str| false;
    assert!(leases
        .claim("user-1", "antigravity", "abc", "pty-2", &nothing_live)
        .is_ok());
}

#[test]
fn releasing_a_terminal_frees_its_session() {
    let leases = SessionLeases::new();
    let live = |_: &str| true;
    assert!(leases
        .claim("user-1", "antigravity", "abc", "pty-1", &live)
        .is_ok());
    leases.release("pty-1");
    assert!(leases
        .claim("user-1", "antigravity", "abc", "pty-2", &live)
        .is_ok());
}
