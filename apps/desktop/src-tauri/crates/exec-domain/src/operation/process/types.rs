use std::collections::HashMap;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Arc;

use tokio::sync::mpsc;

use super::super::policy::OperationPolicy;
use super::registry::ChildProcessRegistry;
use crate::reliability::ServiceError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessStream {
    Stdout,
    Stderr,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessProgress {
    pub stream: ProcessStream,
    pub text: String,
}

pub type ProgressCallback = Arc<dyn Fn(ProcessProgress) + Send + Sync + 'static>;

#[derive(Clone)]
pub struct ProcessSpec {
    pub program: OsString,
    pub args: Vec<OsString>,
    pub cwd: Option<PathBuf>,
    pub env: HashMap<OsString, OsString>,
    pub policy: OperationPolicy,
    pub output_limit_bytes: usize,
    pub progress: Option<ProgressCallback>,
    /// Registry this child's process group joins while it runs. Defaults to the
    /// process-wide registry so exit teardown sees every supervised child;
    /// tests inject an isolated registry to stay independent of global state.
    pub registry: Arc<ChildProcessRegistry>,
}

impl std::fmt::Debug for ProcessSpec {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ProcessSpec")
            .field("program", &self.program)
            .field("args_count", &self.args.len())
            .field("cwd", &self.cwd)
            .field("env_keys", &self.env.keys().collect::<Vec<_>>())
            .field("policy", &self.policy)
            .field("output_limit_bytes", &self.output_limit_bytes)
            .field("has_progress_callback", &self.progress.is_some())
            .finish()
    }
}

impl ProcessSpec {
    pub fn new(program: impl Into<OsString>, policy: OperationPolicy) -> Self {
        Self {
            program: program.into(),
            args: Vec::new(),
            cwd: None,
            env: HashMap::new(),
            policy,
            output_limit_bytes: 1024 * 1024,
            progress: None,
            registry: ChildProcessRegistry::global(),
        }
    }

    pub fn args<I, S>(mut self, args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        self.args = args.into_iter().map(Into::into).collect();
        self
    }

    pub fn cwd(mut self, cwd: impl Into<PathBuf>) -> Self {
        self.cwd = Some(cwd.into());
        self
    }

    pub fn env(mut self, key: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.insert(key.into(), value.into());
        self
    }

    pub fn output_limit_bytes(mut self, bytes: usize) -> Self {
        self.output_limit_bytes = bytes.max(1);
        self
    }

    pub fn on_progress(mut self, callback: ProgressCallback) -> Self {
        self.progress = Some(callback);
        self
    }

    #[cfg(test)]
    pub(super) fn registry(mut self, registry: Arc<ChildProcessRegistry>) -> Self {
        self.registry = registry;
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessOutput {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessFailureKind {
    Spawn,
    Exit,
    Cancelled,
    InactivityTimeout,
    HardTimeout,
    Termination,
}

#[derive(Debug, Clone)]
pub struct ProcessFailure {
    pub kind: ProcessFailureKind,
    /// Boxed so the failure stays small in `Result` (Clippy result_large_err).
    pub error: Box<ServiceError>,
    /// Bounded private diagnostics. T15 wires this to redacted correlation
    /// logging; it is intentionally never copied into the user-safe error.
    #[allow(dead_code)]
    pub output: Option<ProcessOutput>,
}

impl ProcessFailure {
    pub(super) fn without_output(kind: ProcessFailureKind, error: ServiceError) -> Self {
        Self {
            kind,
            error: Box::new(error),
            output: None,
        }
    }
}

pub(super) struct ProgressChunk {
    pub(super) stream: ProcessStream,
    pub(super) text: String,
}

pub(super) type ProgressSender = mpsc::Sender<ProgressChunk>;
