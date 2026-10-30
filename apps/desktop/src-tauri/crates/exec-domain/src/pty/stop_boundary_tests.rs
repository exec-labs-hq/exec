use super::*;

#[derive(Debug)]
struct Unstoppable;
impl portable_pty::ChildKiller for Unstoppable {
    fn kill(&mut self) -> std::io::Result<()> {
        Err(std::io::Error::other("cannot stop"))
    }
    fn clone_killer(&self) -> Box<dyn portable_pty::ChildKiller + Send + Sync> {
        Box::new(Unstoppable)
    }
}
impl portable_pty::Child for Unstoppable {
    fn try_wait(&mut self) -> std::io::Result<Option<portable_pty::ExitStatus>> {
        Err(std::io::Error::other("unknown"))
    }
    fn wait(&mut self) -> std::io::Result<portable_pty::ExitStatus> {
        Err(std::io::Error::other("unknown"))
    }
    fn process_id(&self) -> Option<u32> {
        None
    }
    #[cfg(windows)]
    fn as_raw_handle(&self) -> Option<std::os::windows::io::RawHandle> {
        None
    }
}

#[test]
fn failed_supervised_close_retains_native_ownership() {
    let manager = PtyManager::new();
    let pair = native_pty_system()
        .openpty(initial_size(DEFAULT_COLS, DEFAULT_ROWS))
        .unwrap();
    manager.ptys.lock().unwrap().insert(
        "unstoppable".into(),
        PtyInstance {
            writer: Arc::new(Mutex::new(pair.master.take_writer().unwrap())),
            child: Box::new(Unstoppable),
            master: pair.master,
            owner: SubscriberId::from_authorized_host_id("test".into()),
            user_id: "user-1".into(),
            thread_id: "thread-1".into(),
        },
    );
    manager.close_supervised("unstoppable");
    assert!(
        manager.is_live("unstoppable"),
        "failed teardown must retain ownership, not claim absence"
    );
}
