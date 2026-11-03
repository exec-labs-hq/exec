use super::*;

/// The Harness Host seam.
pub struct HarnessHostBridge {
    pub(super) shared: Arc<Shared>,
}

impl HarnessHostBridge {
    /// Spawn the Harness Host and complete the handshake.
    ///
    /// `Err` means there is no host: spawn failed, the handshake timed out, the
    /// host sent `fatal`, or the protocol versions disagree. The caller decides
    /// what the user sees; that wiring deliberately does not live here.
    pub fn spawn(
        core_root: &Path,
        registry: Arc<ChildProcessRegistry>,
        observer: Arc<dyn EventObserver>,
        launch_config: HarnessHostLaunchConfig,
    ) -> Result<Self, String> {
        let (program, entrypoint) = harness_host_program(core_root)?;
        let mut command = Command::new(program);
        command
            .arg(entrypoint)
            .current_dir(core_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped()) // protocol ONLY
            .stderr(Stdio::piped()); // diagnostics, forwarded to our log

        if !launch_config.executable_paths.is_empty() {
            let encoded = serde_json::to_string(&launch_config.executable_paths)
                .map_err(|_| "could not prepare the coding agent settings".to_string())?;
            command.env("EXEC_HARNESS_EXECUTABLES_JSON", encoded);
        }
        if let Some(directory) = launch_config
            .diagnostics_directory
            .as_ref()
            .and_then(|path| path.to_str())
        {
            command.env("EXEC_DIAGNOSTICS_DIR", directory);
        }
        if matches!(
            launch_config.diagnostic_channel.as_str(),
            "development" | "packaged"
        ) {
            command.env("EXEC_BUILD_CHANNEL", &launch_config.diagnostic_channel);
        }
        command.envs(&launch_config.sensitive_environment);

        // `tsx` is a wrapper that spawns the real `node`, and adapters will spawn
        // vendor CLIs below that. Only a process group makes the whole tree
        // reachable by one signal, which is what keeps a wedged vendor process
        // from surviving app exit and holding a worktree open.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }

        let mut child = command
            .spawn()
            .map_err(|error| format!("failed to start the coding agent host: {error}"))?;
        let tracked = registry.track_group(child.id());

        let stdout = child.stdout.take().expect("stdout was piped");
        let stderr = child.stderr.take().expect("stderr was piped");
        let mut stdin = child.stdin.take().expect("stdin was piped");

        // Hello goes out before we wait: the host blocks on it before answering.
        let hello = encode(&host::hello());
        if let Err(error) = stdin
            .write_all(hello.as_bytes())
            .and_then(|()| stdin.flush())
        {
            let _ = kill_tree(&mut child);
            return Err(format!("failed to greet the coding agent host: {error}"));
        }

        forward_stderr(stderr);
        // A pipe read has no portable deadline. Keep it off the startup worker
        // and receive the outcome with a real timeout; on expiry the process
        // tree is killed, which releases the reader thread at EOF.
        let (handshake_sender, handshake_receiver) = std::sync::mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("harness-host-handshake".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let result = handshake(&mut reader, HANDSHAKE_TIMEOUT);
                let _ = handshake_sender.send((result, reader));
            })
            .map_err(|error| format!("could not start coding agent host reader: {error}"))?;
        let (ready, reader) = match handshake_receiver.recv_timeout(HANDSHAKE_TIMEOUT) {
            Ok((Ok(ready), reader)) => (ready, reader),
            Ok((Err(error), _reader)) => {
                let _ = kill_tree(&mut child);
                return Err(error);
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                let _ = kill_tree(&mut child);
                return Err("the coding agent host did not start in time".into());
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                let _ = kill_tree(&mut child);
                return Err("the coding agent host stopped before it was ready".into());
            }
        };

        let writer = HostWriter::spawn(stdin, WRITER_LIMITS);
        let content_worker = ContentWorker::spawn(observer.clone(), writer.clone());
        let shared = Arc::new(Shared {
            writer,
            pending: Mutex::new(HashMap::new()),
            sequences: Mutex::new(SequenceGuard::new()),
            counters: Mutex::new(BridgeCounters::default()),
            observer,
            child: Mutex::new(Some(child)),
            _tracked: Mutex::new(Some(tracked)),
            ready: OnceLock::new(),
            shutting_down: Mutex::new(false),
            terminal: AtomicBool::new(false),
            reader_finished: (Mutex::new(true), Condvar::new()),
            stop: StopWitness::new(),
            next_request_id: Mutex::new(0),
            quarantined_sessions: Mutex::new(HashSet::new()),
            active_turns: Mutex::new(HashMap::new()),
            binding_generations: Mutex::new(HashMap::new()),
            durable_ready: Mutex::new(HashMap::new()),
            content_worker,
            self_ref: OnceLock::new(),
        });
        let _ = shared.self_ref.set(Arc::downgrade(&shared));
        let _ = shared.ready.set(ready);

        spawn_reader(shared.clone(), reader);
        spawn_writer_watchdog(&shared);
        Ok(Self { shared })
    }
}

fn harness_host_program(core_root: &Path) -> Result<(PathBuf, &'static str), String> {
    if let Some(node) = std::env::var_os("EXEC_HARNESS_NODE_BINARY") {
        let node = PathBuf::from(node);
        if is_executable_regular_file(&node) {
            return Ok((node, "dist/harness-host/main.js"));
        }
        return Err("the bundled coding agent runtime is unavailable".into());
    }
    let tsx = core_root.join("node_modules/.bin/tsx");
    Ok((tsx, "src/harness-host/main.ts"))
}

fn is_executable_regular_file(path: &Path) -> bool {
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        return false;
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}
