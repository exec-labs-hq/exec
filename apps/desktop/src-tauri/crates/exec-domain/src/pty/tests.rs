use super::*;
use crate::orchestration::delegation::WorkerDelegationEnvironment;

#[test]
fn normalizes_zero_initial_size() {
    let size = initial_size(0, 0);
    assert_eq!(size.cols, DEFAULT_COLS);
    assert_eq!(size.rows, DEFAULT_ROWS);
}

#[test]
fn clamps_resize_size() {
    let size = normalize_size(0, 0);
    assert_eq!(size.cols, MIN_COLS);
    assert_eq!(size.rows, MIN_ROWS);
}

#[cfg(not(target_os = "windows"))]
#[test]
fn ignores_relative_shell_paths() {
    assert!(!shell_is_usable("zsh"));
}

#[test]
fn thread_close_requires_matching_thread_window_and_user() {
    let owner = SubscriberId::from_authorized_host_id("console".to_owned());
    assert!(matches_thread_owner(
        "thread-a", &owner, "user-a", "thread-a", &owner, "user-a",
    ));
    assert!(!matches_thread_owner(
        "thread-a", &owner, "user-a", "thread-b", &owner, "user-a",
    ));
    let other_owner = SubscriberId::from_authorized_host_id("other-window".to_owned());
    assert!(!matches_thread_owner(
        "thread-a",
        &owner,
        "user-a",
        "thread-a",
        &other_owner,
        "user-a",
    ));
    assert!(!matches_thread_owner(
        "thread-a", &owner, "user-a", "thread-a", &owner, "user-b",
    ));
}

#[test]
fn a_delegated_agent_receives_the_packaged_execctl_before_login_path_entries() {
    let launch = PtyLaunch::agent_with_delegation(
        PathBuf::from("/usr/bin/true"),
        Vec::new(),
        WorkerDelegationEnvironment {
            capability: "capability".into(),
            daemon_endpoint: "/tmp/execd.sock".into(),
            execctl_directory: Some("/Applications/Exec.app/Contents/MacOS".into()),
            run_dir: Some("/tmp/worktree/.exec/runs/run-1/workers/worker-1".into()),
            run_id: Some("run-1".into()),
            planning_directory: Some(
                "/tmp/worktree/.exec/goals/oauth-device-flow/runs/run-1/planning".into(),
            ),
            worker_id: Some("worker-1".into()),
            generation: Some(2),
            worker: None,
        },
    );
    let (command, _teardown) = launch.into_command(PathBuf::from("/tmp")).unwrap();
    let paths: Vec<_> = std::env::split_paths(command.get_env("PATH").unwrap()).collect();

    assert_eq!(
        paths.first(),
        Some(&PathBuf::from("/Applications/Exec.app/Contents/MacOS"))
    );
    assert_eq!(
        command.get_env("EXEC_DELEGATION_CAP"),
        Some("capability".as_ref())
    );
    assert_eq!(
        command.get_env("EXEC_DAEMON_ENDPOINT"),
        Some("/tmp/execd.sock".as_ref())
    );
    assert_eq!(
        command.get_env("EXEC_RUN_DIR"),
        Some("/tmp/worktree/.exec/runs/run-1/workers/worker-1".as_ref())
    );
    assert_eq!(command.get_env("EXEC_RUN_ID"), Some("run-1".as_ref()));
    assert_eq!(
        command.get_env("EXEC_PLANNING_DIR"),
        Some("/tmp/worktree/.exec/goals/oauth-device-flow/runs/run-1/planning".as_ref())
    );
    assert_eq!(command.get_env("EXEC_WORKER_ID"), Some("worker-1".as_ref()));
    assert_eq!(
        command.get_env("EXEC_WORKER_GENERATION"),
        Some("2".as_ref())
    );
    assert_eq!(command.get_env("EXEC_BROWSER_MCP_URL"), None);
    assert_eq!(command.get_env("EXEC_BROWSER_MCP_TOKEN"), None);
    assert_eq!(command.get_env("EXEC_BROWSER_MCP_BRIDGE_DIR"), None);
}

#[cfg(not(target_os = "windows"))]
#[test]
fn reader_eof_terminates_a_child_that_closed_its_terminal_handles() {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(initial_size(DEFAULT_COLS, DEFAULT_ROWS))
        .expect("test PTY opens");
    let mut command = CommandBuilder::new("/bin/sh");
    command.args(["-c", "exec 1>&-; sleep 60"]);
    let child = pair
        .slave
        .spawn_command(command)
        .expect("test child starts");
    let writer = Arc::new(Mutex::new(
        pair.master
            .take_writer()
            .expect("test PTY writer is available"),
    ));
    let instance = PtyInstance {
        writer,
        child,
        master: pair.master,
        owner: SubscriberId::from_authorized_host_id("test-window".to_owned()),
        user_id: "test-user".into(),
        thread_id: "test-thread".into(),
        _browser_teardown: None,
    };

    let started = Instant::now();
    assert_eq!(reap_after_reader_eof(instance), Some(1));
    assert!(started.elapsed() < TERMINATION_WAIT_BOUND);
}
