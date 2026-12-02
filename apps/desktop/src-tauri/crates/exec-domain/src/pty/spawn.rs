//! PTY allocation, reader ownership, and owner-scoped output delivery.

use super::*;

/// Allocate the PTY, register it, and start the reader and emitter threads.
///
/// The reader owns map removal. Its output crosses a bounded queue and only
/// reaches the Webview window that created the terminal.
#[allow(clippy::too_many_arguments)]
pub fn spawn_pty(
    context: &AppContext,
    owner: SubscriberId,
    id: String,
    thread_id: String,
    user_id: String,
    cwd: PathBuf,
    cols: u16,
    rows: u16,
    mut launch: PtyLaunch,
    manager: &Arc<PtyManager>,
    mut observer: Option<Box<dyn PtyObserver>>,
) -> Result<(), ServiceError> {
    let lease = manager.runner_launch_lease(&user_id)?;
    {
        let ptys = ptys(manager)?;
        if ptys.contains_key(&id) {
            return Err(pty_error(
                "terminal_exists",
                "This terminal is already running.",
                false,
            ));
        }
    }

    let pty_system = native_pty_system();
    let pair = pty_system.openpty(initial_size(cols, rows)).map_err(|_| {
        pty_error(
            "terminal_unavailable",
            "The terminal service is unavailable on this system.",
            true,
        )
    })?;

    if let Some(home_root) = manager.home_root() {
        launch.set_default_home_root(home_root);
    }
    let spawn_failure = launch.spawn_failure();
    let tool_grant = launch.take_tool_grant();
    let cmd = launch.into_command(cwd)?;
    let writer = Arc::new(Mutex::new(pair.master.take_writer().map_err(|_| {
        pty_error(
            "terminal_unavailable",
            "The terminal input stream is unavailable.",
            true,
        )
    })?));
    let mut reader = pair.master.try_clone_reader().map_err(|_| {
        pty_error(
            "terminal_unavailable",
            "The terminal output stream is unavailable.",
            true,
        )
    })?;
    let (sender, receiver) = sync_channel::<Output>(OUTPUT_QUEUE_CHUNKS);
    {
        let mut ptys = ptys(manager)?;
        if ptys.contains_key(&id) {
            return Err(pty_error(
                "terminal_exists",
                "This terminal is already running.",
                false,
            ));
        }
        manager.validate_runner_launch(lease.as_ref())?;
        let child = pair.slave.spawn_command(cmd).map_err(|_| spawn_failure)?;
        ptys.insert(
            id.clone(),
            PtyInstance {
                _tool_grant: tool_grant,
                writer: writer.clone(),
                child,
                master: pair.master,
                owner: owner.clone(),
                user_id,
                thread_id: thread_id.clone(),
                output: Some(sender.clone()),
            },
        );
        if let Err(error) = manager.validate_runner_launch(lease.as_ref()) {
            if ptys
                .get_mut(&id)
                .is_some_and(|instance| terminate_pty(instance).is_ok())
            {
                ptys.remove(&id);
            } else {
                tracing::warn!(target: "pty", "A stale runner terminal could not be confirmed stopped");
            }
            return Err(error);
        }
        if let Some(instance) = ptys.get(&id) {
            if let Some(grant) = &instance._tool_grant {
                grant.bind_process(instance.child.process_id());
            }
        }
    }
    let read_id = id.clone();
    let read_events = context.events();
    let read_clock = context.clock();
    let read_owner = owner.clone();
    let read_thread_id = thread_id.clone();
    let read_manager = manager.clone();
    let read_writer = Arc::downgrade(&writer);
    let _ = std::thread::Builder::new()
        .name(format!("pty-reader-{read_id}"))
        .spawn(move || {
            let mut buf = vec![0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if let Some(observer) = observer.as_mut() {
                            let text = String::from_utf8_lossy(&buf[..n]);
                            observer.on_output(&text, read_clock.now_millis());
                        }
                        if sender.send(Output::Data(buf[..n].to_vec())).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            let (code, quiescent, retired) = {
                let mut instances = read_manager.ptys.lock().unwrap_or_else(|p| p.into_inner());
                match instances.get_mut(&read_id) {
                    Some(instance)
                        if std::ptr::eq(read_writer.as_ptr(), Arc::as_ptr(&instance.writer)) =>
                    {
                        let code = instance.child.try_wait().ok().flatten().map(|status| {
                            if status.success() {
                                0
                            } else {
                                1
                            }
                        });
                        if terminate_pty(instance).is_ok() {
                            let code = code.or_else(|| {
                                instance.child.try_wait().ok().flatten().map(|status| {
                                    if status.success() {
                                        0
                                    } else {
                                        1
                                    }
                                })
                            });
                            (code, true, instances.remove(&read_id))
                        } else {
                            (None, false, None)
                        }
                    }
                    Some(_) => (None, false, None),
                    None => (None, true, None),
                }
            };
            drop(retired); // Release the retired owner after leaving the shared map.
            if quiescent {
                if let Some(observer) = observer.as_mut() {
                    observer.on_exit(code, read_clock.now_millis());
                }
            }
            if quiescent {
                emit_exit(
                    read_events.as_ref(),
                    &read_owner,
                    &read_id,
                    &read_thread_id,
                    "eof",
                );
            }
        });

    let emit_events = context.events();
    let emit_scope = if owner.as_str() == "*" {
        EventScope::Everyone
    } else {
        EventScope::Owner(owner)
    };
    let _ = std::thread::Builder::new()
        .name(format!("pty-emitter-{id}"))
        .spawn(move || output::run_emitter(receiver, emit_events, emit_scope, &id));

    Ok(())
}

/// Reap a terminal after its PTY reaches EOF without ever retaining a live,
/// unreachable child. A normal EOF has already exited and is observed without
/// blocking. If a process closed its terminal handles while remaining alive,
/// apply the same bounded tree termination used by explicit terminal close.
#[cfg(test)]
pub(crate) fn reap_after_reader_eof(mut instance: PtyInstance) -> Option<i32> {
    match instance.child.try_wait() {
        Ok(Some(status)) => Some(if status.success() { 0 } else { 1 }),
        Ok(None) => {
            let _ = terminate_pty(&mut instance);
            instance
                .child
                .try_wait()
                .ok()
                .flatten()
                .map(|status| if status.success() { 0 } else { 1 })
        }
        Err(_) => None,
    }
}

/// Receives durable supervision observations from a private PTY stream.
///
/// The PTY owns bytes and process lifetime. Domain areas that derive durable
/// worker state can observe those facts without giving the PTY a dependency on
/// orchestration or any host runtime.
pub trait PtyObserver: Send {
    fn on_output(&mut self, output: &str, observed_at_ms: i64);
    fn on_exit(&mut self, exit_code: Option<i32>, observed_at_ms: i64);
}
