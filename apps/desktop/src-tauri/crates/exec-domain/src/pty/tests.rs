use super::*;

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
        _tool_grant: None,
        writer,
        child,
        master: pair.master,
        owner: SubscriberId::from_authorized_host_id("test-window".to_owned()),
        user_id: "test-user".into(),
        thread_id: "test-thread".into(),
        output: None,
    };

    let started = Instant::now();
    assert_eq!(reap_after_reader_eof(instance), Some(1));
    assert!(started.elapsed() < TERMINATION_WAIT_BOUND);
}
