//! Process death and cleanup completion are distinct lifecycle facts.
use super::*;

impl HarnessHostBridge {
    /// Queue saturation is diagnostic pressure, not proof of process death.
    pub(crate) fn is_terminal(&self) -> bool {
        self.shared.terminal.load(Ordering::Acquire)
    }

    /// A replacement cannot own streams while the old reader still cleans
    /// interrupted output. Timeout leaves that old fence owned by the runtime.
    pub(crate) fn wait_for_disconnect(&self, bound: Duration) -> Result<(), String> {
        let (finished, signal) = &self.shared.reader_finished;
        let finished = finished
            .lock()
            .map_err(|_| "Coding agent cleanup is unavailable.".to_string())?;
        let (finished, _) = signal
            .wait_timeout_while(finished, bound, |finished| !*finished)
            .map_err(|_| "Coding agent cleanup is unavailable.".to_string())?;
        if !*finished {
            return Err("Coding agents are still stopping. Try again shortly.".into());
        }
        Ok(())
    }
}
