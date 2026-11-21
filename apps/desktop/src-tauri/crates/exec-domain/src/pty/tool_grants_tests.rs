use super::*;
fn scope(terminal: &str) -> TerminalToolScope {
    TerminalToolScope {
        user_id: "u".into(),
        account_epoch: 1,
        thread_id: "t".into(),
        terminal_id: terminal.into(),
        project_id: "p".into(),
        workspace_path: "/tmp".into(),
        harness_id: "droid".into(),
        capability_id: String::new(),
        expires_at_ms: 0,
    }
}
#[test]
fn terminal_tool_grant_rejects_reaped_vendor_while_native_owner_is_retained() {
    let manager = PtyManager::new();
    let grants = manager.tool_grants();
    let live = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let account = live.clone();
    let (secret, grant) = grants
        .issue(
            scope("terminal"),
            Arc::new(move || account.load(std::sync::atomic::Ordering::SeqCst)),
        )
        .unwrap();
    let pair = native_pty_system().openpty(initial_size(80, 24)).unwrap();
    let mut command = CommandBuilder::new("/usr/bin/python3");
    command.args(["-c", "import sys;sys.stdin.buffer.readline()"]);
    let child = pair.slave.spawn_command(command).unwrap();
    let process_id = child.process_id().unwrap();
    manager.ptys.lock().unwrap().insert(
        "terminal".into(),
        PtyInstance {
            _tool_grant: Some(grant),
            writer: Arc::new(Mutex::new(pair.master.take_writer().unwrap())),
            child,
            master: pair.master,
            owner: SubscriberId::from_authorized_host_id("test".into()),
            user_id: "u".into(),
            thread_id: "t".into(),
            output: None,
        },
    );
    manager.ptys.lock().unwrap()["terminal"]
        ._tool_grant
        .as_ref()
        .unwrap()
        .bind_process(Some(process_id));
    let verified = grants
        .for_process(process_id)
        .expect("live vendor authority");
    assert!(
        grants.verify(&secret).is_none(),
        "Droid grants cannot be replayed as bearer tokens"
    );
    live.store(false, std::sync::atomic::Ordering::SeqCst);
    assert!(
        !grants.valid(&verified),
        "an invalid account lease fences existing authority"
    );
    live.store(true, std::sync::atomic::Ordering::SeqCst);
    let mut expired = verified.clone();
    expired.expires_at_ms = chrono::Utc::now().timestamp_millis() - 1;
    grants.0.lock().unwrap()[0].scope = expired.clone();
    assert!(
        !grants.valid(&expired),
        "expired scopes fail even while the vendor lives"
    );
    grants.0.lock().unwrap()[0].scope = verified.clone();
    assert!(grants.valid(&verified));
    manager.ptys.lock().unwrap()["terminal"]
        .writer
        .lock()
        .unwrap()
        .write_all(b"done\n")
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while grants.valid(&verified) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(
        manager.is_live("terminal"),
        "the cleanup owner is deliberately retained"
    );
    assert!(
        !grants.valid(&verified),
        "a reaped PID can never keep tool authority"
    );
    assert!(grants.for_process(process_id).is_none());
    manager.close_all();
}
#[test]
fn terminal_tool_grants_reserve_bounded_unique_owners_and_revoke_failed_spawns() {
    let grants = Arc::new(TerminalToolGrants::default());
    let (_, first) = grants.issue(scope("one"), Arc::new(|| true)).unwrap();
    assert!(grants.issue(scope("one"), Arc::new(|| true)).is_err());
    drop(first);
    assert!(
        grants.0.lock().unwrap().is_empty(),
        "failed-spawn launch guard revokes its reservation"
    );
    let owners: Vec<_> = (0..MAX_GRANTS)
        .map(|i| {
            grants
                .issue(scope(&i.to_string()), Arc::new(|| true))
                .unwrap()
                .1
        })
        .collect();
    assert!(grants.issue(scope("overflow"), Arc::new(|| true)).is_err());
    drop(owners);
    assert!(grants.0.lock().unwrap().is_empty());
}

#[test]
fn terminal_authority_checks_do_not_wait_for_an_unrelated_terminal_close() {
    let manager = PtyManager::new();
    let grants = manager.tool_grants();
    let (_, grant) = grants.issue(scope("terminal"), Arc::new(|| true)).unwrap();
    let pair = native_pty_system().openpty(initial_size(80, 24)).unwrap();
    let mut command = CommandBuilder::new("/usr/bin/python3");
    command.args(["-c", "import sys;sys.stdin.buffer.readline()"]);
    let child = pair.slave.spawn_command(command).unwrap();
    let process_id = child.process_id().unwrap();
    manager.ptys.lock().unwrap().insert(
        "terminal".into(),
        PtyInstance {
            _tool_grant: Some(grant),
            writer: Arc::new(Mutex::new(pair.master.take_writer().unwrap())),
            child,
            master: pair.master,
            owner: SubscriberId::from_authorized_host_id("test".into()),
            user_id: "u".into(),
            thread_id: "t".into(),
            output: None,
        },
    );
    manager.ptys.lock().unwrap()["terminal"]
        ._tool_grant
        .as_ref()
        .unwrap()
        .bind_process(Some(process_id));
    let verified = grants.for_process(process_id).unwrap();
    let (sender, receiver) = std::sync::mpsc::channel();
    let locked = manager.ptys.lock().unwrap();
    std::thread::spawn(move || {
        let _ = sender.send(grants.valid(&verified));
    });
    let result = receiver.recv_timeout(Duration::from_millis(150));
    drop(locked);
    manager.close_all();
    assert_eq!(
        result,
        Ok(true),
        "another terminal close must not delay authorization"
    );
}

#[test]
fn failed_process_binding_revokes_its_pending_entry_without_dropping_the_owner() {
    let grants = Arc::new(TerminalToolGrants::default());
    let (_, guard) = grants.issue(scope("unbound"), Arc::new(|| true)).unwrap();
    guard.bind_process(Some(u32::MAX));
    assert!(
        grants.0.lock().unwrap().is_empty(),
        "failed OS binding cannot remain pending"
    );
    assert_eq!(
        guard.harness_id(),
        "droid",
        "native cleanup guard is still retained"
    );
}
#[test]
fn numeric_pid_reuse_skips_a_stale_retained_grant_before_a_live_birth() {
    let grants = Arc::new(TerminalToolGrants::default());
    let (_, _old) = grants.issue(scope("stale"), Arc::new(|| true)).unwrap();
    let (_, _new) = grants.issue(scope("live"), Arc::new(|| true)).unwrap();
    let process = ProcessIdentity::capture(std::process::id()).unwrap();
    {
        let mut entries = grants.0.lock().unwrap();
        entries[0].process = Some(process.stale_birth());
        entries[1].process = Some(process);
    }
    assert_eq!(
        grants
            .for_process(process.pid())
            .map(|scope| scope.terminal_id),
        Some("live".into())
    );
}
