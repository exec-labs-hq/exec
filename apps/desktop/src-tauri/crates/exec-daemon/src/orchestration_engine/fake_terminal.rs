//! A terminal executor that records what the engine asks of it and spawns nothing.

use std::collections::HashSet;
use std::sync::Mutex;

use super::executor_select::ExecutorError;
use super::executor_terminal::{TerminalExecutor, TerminalLaunchRequest};

#[derive(Default)]
pub(super) struct FakeTerminal {
    pub spawned: Mutex<Vec<TerminalLaunchRequest>>,
    pub fail_agents: Mutex<HashSet<String>>,
    pub terminated: Mutex<Vec<String>>,
    pub seen_terminated: Mutex<HashSet<String>>,
    pub typed_inputs: Mutex<Vec<(String, String)>>,
}

impl TerminalExecutor for FakeTerminal {
    fn spawn_terminal(&self, req: &TerminalLaunchRequest, _: i64) -> Result<(), ExecutorError> {
        if self.fail_agents.lock().unwrap().contains(&req.agent_id) {
            return Err(ExecutorError::pre_start("terminal_launch_failed", "err"));
        }
        self.spawned.lock().unwrap().push(req.clone());
        Ok(())
    }
    fn is_quiescent(&self, _: &str) -> Result<bool, ExecutorError> {
        Ok(true)
    }
    fn terminate_process_group(&self, pty_id: &str) -> Result<bool, ExecutorError> {
        let fresh = self.seen_terminated.lock().unwrap().insert(pty_id.into());
        if fresh {
            self.terminated.lock().unwrap().push(pty_id.to_string());
        }
        Ok(fresh)
    }
    fn write_composer_input(&self, pty_id: &str, text: &str) -> Result<String, ExecutorError> {
        let payload = super::executor_terminal::format_composer_input(text);
        self.typed_inputs
            .lock()
            .unwrap()
            .push((pty_id.to_string(), payload.clone()));
        Ok(payload)
    }
}
