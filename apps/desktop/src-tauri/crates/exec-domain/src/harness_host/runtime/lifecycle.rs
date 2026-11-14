//! Host process lifecycle, supervision, and recovery.

use super::*;

impl HarnessHostRuntime {
    pub fn new(
        store: Arc<Store>,
        artifact_root: PathBuf,
        diagnostics_directory: Option<PathBuf>,
        diagnostic_channel: String,
    ) -> Self {
        Self::with_capabilities(
            store,
            artifact_root,
            diagnostics_directory,
            diagnostic_channel,
            HarnessRuntimeCapabilities::detached(),
        )
    }

    pub fn with_capabilities(
        store: Arc<Store>,
        artifact_root: PathBuf,
        diagnostics_directory: Option<PathBuf>,
        diagnostic_channel: String,
        capabilities: HarnessRuntimeCapabilities,
    ) -> Self {
        Self {
            state: Mutex::new(RuntimeState::Vacant),
            started: Condvar::new(),
            store,
            artifacts: Arc::new(ArtifactStore::new(artifact_root)),
            artifact_recovery_complete: Arc::new(Mutex::new(false)),
            artifact_recovery_gate: Arc::new(Mutex::new(())),
            commit_health: Arc::new(CommitHealthMonitor::new()),
            health_supervisor_generation: Arc::new(AtomicU64::new(0)),
            diagnostics: Arc::new(TranscriptDiagnosticCounters::default()),
            events: capabilities.events,
            secrets: capabilities.secrets,
            request_diagnostics: capabilities.request_diagnostics,
            diagnostics_directory,
            diagnostic_channel,
            admission_gates: Mutex::new(HashMap::new()),
            attachment_gates: Mutex::new(HashMap::new()),
            sends_in_flight: Mutex::new(HashSet::new()),
            scoped_sessions: Arc::new(Mutex::new(HashMap::new())),
            scoped_session_watchers: Arc::new(Mutex::new(HashMap::new())),
            scoped_session_failures: Arc::new(Mutex::new(HashMap::new())),
            retired_scoped_sessions: Arc::new(Mutex::new(VecDeque::new())),
            background_liveness: Arc::new(BackgroundLiveness::default()),
            canvas_mcp: capabilities.canvas_mcp,
        }
    }

    pub fn bridge(&self, user_id: &str) -> Result<Arc<HarnessHostBridge>, String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "Harness Host is unavailable.".to_string())?;
        let mut stale = None;
        loop {
            match &*state {
                RuntimeState::Running {
                    user_id: running_user_id,
                    bridge,
                } if running_user_id == user_id && !bridge.is_terminal() => {
                    return Ok(bridge.clone());
                }
                RuntimeState::Running { .. } => {
                    // A desktop host is scoped to its authenticated user because
                    // executable overrides are user-local. Tear it down before
                    // starting the next user's process so no configuration can
                    // cross an account boundary.
                    stale = match std::mem::replace(&mut *state, RuntimeState::Starting) {
                        RuntimeState::Running { user_id, bridge } => Some((user_id, bridge)),
                        _ => unreachable!("matched Running state"),
                    };
                    break;
                }
                RuntimeState::Starting => {
                    // Bounded: an unbounded wait here makes this caller's fate
                    // depend entirely on another caller's spawn, with no bound of
                    // its own. The start it waits on is itself bounded by the
                    // handshake, so exceeding this means that start is wedged.
                    let (next, outcome) = self
                        .started
                        .wait_timeout(state, deadlines::HARNESS_START_WAIT_BOUND)
                        .map_err(|_| "Harness Host is unavailable.".to_string())?;
                    if outcome.timed_out() && matches!(&*next, RuntimeState::Starting) {
                        return Err("Coding agents are still starting.".to_string());
                    }
                    state = next;
                }
                RuntimeState::Vacant => {
                    *state = RuntimeState::Starting;
                    break;
                }
            }
        }
        drop(state);
        // Keep Starting installed during teardown and boot so concurrent
        // callers wait for exactly one replacement of this process epoch.
        if let Some((old_user, stale)) = stale {
            stale.shutdown();
            if let Err(error) = stale.wait_for_disconnect(deadlines::HARNESS_START_WAIT_BOUND) {
                let mut state = self
                    .state
                    .lock()
                    .map_err(|_| "Harness Host is unavailable.".to_string())?;
                *state = RuntimeState::Running {
                    user_id: old_user,
                    bridge: stale,
                };
                self.started.notify_all();
                return Err(error);
            }
            self.clear_scoped_sessions();
            self.background_liveness.clear();
        }

        let result = (|| {
            self.ensure_artifact_recovery()?;
            let core_root = resolve_core_root()?;
            let executable_paths = self.store.harness_executable_paths(user_id)?;
            let mut sensitive_environment = std::collections::HashMap::new();
            if let Ok(Some(api_key)) = self.secrets.harness_api_key(user_id, "claude_code") {
                sensitive_environment.insert("EXEC_HARNESS_CLAUDE_API_KEY".into(), api_key);
            }
            // How agents reach Exec's MCP server (`exec-mcp`).
            for name in ["EXEC_MCP_COMMAND", "EXEC_MCP_SOCKET"] {
                if let Ok(value) = std::env::var(name) {
                    sensitive_environment.insert(name.to_owned(), value);
                }
            }
            let observer: Arc<dyn EventObserver> = Arc::new(RuntimeEventObserver {
                store: self.store.clone(),
                artifacts: self.artifacts.clone(),
                artifact_recovery_complete: self.artifact_recovery_complete.clone(),
                artifact_recovery_gate: self.artifact_recovery_gate.clone(),
                commit_health: self.commit_health.clone(),
                diagnostics: self.diagnostics.clone(),
                events: self.events.clone(),
                user_id: user_id.to_owned(),
                scoped_sessions: self.scoped_sessions.clone(),
                scoped_session_watchers: self.scoped_session_watchers.clone(),
                scoped_session_failures: self.scoped_session_failures.clone(),
                retired_scoped_sessions: self.retired_scoped_sessions.clone(),
                background_liveness: self.background_liveness.clone(),
                canvas_mcp: self.canvas_mcp.clone(),
            });
            HarnessHostBridge::spawn(
                &core_root,
                ChildProcessRegistry::global(),
                observer,
                HarnessHostLaunchConfig {
                    executable_paths,
                    sensitive_environment,
                    diagnostics_directory: self.diagnostics_directory.clone(),
                    diagnostic_channel: self.diagnostic_channel.clone(),
                },
            )
            .map(Arc::new)
        })();

        if let Ok(bridge) = &result {
            self.start_health_supervisor(user_id.to_owned(), bridge.clone());
        }

        let mut state = self
            .state
            .lock()
            .map_err(|_| "Harness Host is unavailable.".to_string())?;
        *state = match &result {
            Ok(bridge) => RuntimeState::Running {
                user_id: user_id.to_string(),
                bridge: bridge.clone(),
            },
            Err(_) => RuntimeState::Vacant,
        };
        self.started.notify_all();
        result
    }

    pub(crate) fn start_health_supervisor(&self, user_id: String, bridge: Arc<HarnessHostBridge>) {
        let supervisors = self.health_supervisor_generation.clone();
        let generation = supervisors.fetch_add(1, Ordering::AcqRel) + 1;
        let health = self.commit_health.clone();
        let health_bridge = bridge.clone();
        let artifact_supervisors = supervisors.clone();
        let artifact_store = self.store.clone();
        let artifacts = self.artifacts.clone();
        let artifact_recovery_gate = self.artifact_recovery_gate.clone();
        let storage_events = self.events.clone();
        let artifact_events = self.events.clone();
        tokio::spawn(async move {
            let mut published = StorageHealth::Healthy;
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                if supervisors.load(Ordering::Acquire) != generation {
                    return;
                }
                let current = health.health();
                if current == published {
                    continue;
                }
                emit_storage_health(storage_events.as_ref(), current);
                if current == StorageHealth::Stalled {
                    health_bridge.interrupt_active_sessions().await;
                }
                published = current;
            }
        });
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                if artifact_supervisors.load(Ordering::Acquire) != generation {
                    return;
                }
                let store = artifact_store.clone();
                let artifacts = artifacts.clone();
                let recovery_gate = artifact_recovery_gate.clone();
                let events = artifact_events.clone();
                let result = tokio::task::spawn_blocking(move || {
                    let _guard = recovery_gate
                        .lock()
                        .map_err(|_| "local output recovery lock is unavailable".to_string())?;
                    artifacts.recover_interrupted(&store, true, chrono::Utc::now().timestamp())
                })
                .await;
                match result {
                    Ok(Ok(recovered)) => {
                        for conversation_id in recovered {
                            crate::event_sink::emit(
                                events.as_ref(),
                                EventScope::Everyone,
                                HARNESS_RESYNCHRONISE,
                                conversation_id,
                            );
                        }
                    }
                    Ok(Err(_)) | Err(_) => {
                        eprintln!("[harness-host] local output recovery is waiting for storage");
                    }
                }
            }
        });
        self.start_idle_reaper(user_id, bridge, generation);
    }

    pub(crate) fn ensure_artifact_recovery(&self) -> Result<(), String> {
        // Bounded acquisition. This gate is held across crash-recovery work, so
        // an unbounded `lock()` here would let one slow recovery pin every
        // caller past any deadline the renderer could enforce.
        let _guard = acquire_until(
            &self.artifact_recovery_gate,
            deadlines::HARNESS_RECOVERY_LOCK_BOUND,
        )
        .ok_or_else(|| "Local output recovery is unavailable.".to_string())?;
        let mut recovered = self
            .artifact_recovery_complete
            .lock()
            .map_err(|_| "Local output recovery is unavailable.".to_string())?;
        if *recovered {
            return Ok(());
        }
        let recovered_conversations = self.artifacts.recover_interrupted(
            &self.store,
            false,
            chrono::Utc::now().timestamp(),
        )?;
        for conversation_id in recovered_conversations {
            crate::event_sink::emit(
                self.events.as_ref(),
                EventScope::Everyone,
                HARNESS_RESYNCHRONISE,
                conversation_id,
            );
        }
        *recovered = true;
        Ok(())
    }

    pub fn shutdown(&self) {
        self.health_supervisor_generation
            .fetch_add(1, Ordering::AcqRel);
        let bridge = match self.state.lock() {
            Ok(mut state) => match std::mem::replace(&mut *state, RuntimeState::Vacant) {
                RuntimeState::Running { bridge, .. } => Some(bridge),
                RuntimeState::Vacant | RuntimeState::Starting => None,
            },
            Err(_) => None,
        };
        self.started.notify_all();
        if let Some(bridge) = bridge {
            bridge.shutdown();
        }
        self.clear_scoped_sessions();
        self.background_liveness.clear();
    }

    /// Restart after a persisted launch setting changes. A running vendor
    /// session cannot safely be switched to a different executable in place.
    pub fn restart(&self) {
        self.shutdown();
    }

    /// A closed conversation must not retain its sequence counter for the rest
    /// of the desktop lifetime. The host may reuse a native id after close.
    pub fn forget_session(&self, conversation_id: &str) {
        if let Ok(state) = self.state.lock() {
            if let RuntimeState::Running { bridge, .. } = &*state {
                bridge.forget_session(conversation_id);
            }
        }
    }
}
