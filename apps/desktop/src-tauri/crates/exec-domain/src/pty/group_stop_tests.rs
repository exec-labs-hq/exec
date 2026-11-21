#![cfg(unix)]
use super::*;

#[test]
fn reaped_leader_does_not_prove_its_process_group_stopped() {
    let pair = native_pty_system()
        .openpty(initial_size(DEFAULT_COLS, DEFAULT_ROWS))
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let pid_file = directory.path().join("child-pid");
    let mut command = CommandBuilder::new("/usr/bin/python3");
    command.args(["-c", "import os,signal,time,sys; pid=os.fork(); (open(sys.argv[1],'w').write(str(pid)),os._exit(0)) if pid else (signal.signal(signal.SIGTERM,signal.SIG_IGN),time.sleep(60))", pid_file.to_str().unwrap()]);
    let mut child = pair.slave.spawn_command(command).unwrap();
    child.wait().unwrap();
    let pid: i32 = std::fs::read_to_string(pid_file).unwrap().parse().unwrap();
    let mut instance = PtyInstance {
        _tool_grant: None,
        writer: Arc::new(Mutex::new(pair.master.take_writer().unwrap())),
        child,
        master: pair.master,
        owner: SubscriberId::from_authorized_host_id("test".into()),
        user_id: "user".into(),
        thread_id: "thread".into(),
        output: None,
    };
    let stopped = terminate_pty(&mut instance);
    let alive = unsafe { libc::kill(pid, 0) == 0 };
    unsafe {
        libc::kill(pid, libc::SIGKILL);
    }
    assert!(
        stopped.is_err() || !alive,
        "a live descendant cannot be acknowledged as stopped"
    );
}
