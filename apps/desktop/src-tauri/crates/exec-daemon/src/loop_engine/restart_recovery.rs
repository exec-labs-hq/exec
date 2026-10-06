//! Drain restart recovery before any writer lane can admit new work.
use super::engine::Engine;
use exec_domain::loops::failure::{PauseCode, PauseFacts};
use exec_domain::store::sessions::StopTarget;
use std::time::{Duration, Instant};

const RECOVERY_BATCH: i64 = 200;
pub(super) const RECOVERY_LIMIT: Duration = Duration::from_secs(30);

fn within_deadline(deadline: Instant) -> Result<(), String> {
    if Instant::now() >= deadline {
        return Err("Exec could not finish recovering saved Loop Runs before startup.".into());
    }
    Ok(())
}

impl Engine {
    pub(super) fn recover_restart_until(
        &self,
        previous_exit: &'static str,
        deadline: Instant,
    ) -> Result<(), String> {
        loop {
            within_deadline(deadline)?;
            // A pause removes the Run from this query. Read the next first page
            // instead of using an offset, which would skip the shrinking rows.
            let running = self.store.running_loop_runs(RECOVERY_BATCH)?;
            within_deadline(deadline)?;
            if running.is_empty() {
                return Ok(());
            }
            let mut failure = None;
            for (user_id, run_id) in running {
                within_deadline(deadline)?;
                let step = (|| {
                    let facts = PauseFacts {
                        subject: Some(previous_exit.into()),
                        ..PauseFacts::default()
                    };
                    let outcome = self.store.pause_pursuit(
                        &user_id,
                        &run_id,
                        PauseCode::ExecRestarted,
                        &facts,
                        self.home.as_deref(),
                        self.now_ms(),
                    )?;
                    if let Some(conversation) = outcome.conversation_id.as_deref() {
                        self.sessions
                            .agent_stop(&user_id, StopTarget::Conversation(conversation))?;
                    }
                    self.store.cancel_run_children(&run_id)?;
                    self.changed(&run_id);
                    Ok(())
                })();
                Self::record_error(&mut failure, step);
                // Finish this Run's durable stop before checking time again;
                // recovery performs no Git, vendor launch, or session-close IO.
                within_deadline(deadline)?;
            }
            // A bad row must fail startup, rather than spin on the same page.
            // As before, other rows in its batch still get a recovery attempt.
            Self::step_result(failure)?;
        }
    }
}
