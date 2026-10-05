//! Ending what is over: pursuits out of time, Runs that settled with their
//! session still open, and Runs a restart left without a session.

use exec_domain::loops::failure::{PauseCode, PauseFacts};
use exec_domain::store::sessions::StopTarget;

use super::engine::{start_key, Engine, ITEMS_PER_PASS};

/// How long the Loop's limit was, in the words of the pause.
fn limit_words(seconds: Option<i64>) -> String {
    match seconds {
        Some(seconds) if seconds >= 3600 && seconds % 3600 == 0 => {
            format!("{} hour", seconds / 3600)
        }
        Some(seconds) if seconds >= 60 => format!("{} minute", seconds / 60),
        _ => "time".to_string(),
    }
}

impl Engine {
    /// Pause pursuits whose time ran out and stop their agents.
    pub(super) fn expire(&self) {
        let now = self.now_ms();
        let Ok(overdue) = self.store.overdue_pursuit_runs(now, ITEMS_PER_PASS) else {
            return;
        };
        for run in overdue {
            let facts = PauseFacts {
                subject: Some(limit_words(run.time_limit_seconds)),
                ..PauseFacts::default()
            };
            let paused = self.store.pause_pursuit(
                &run.user_id,
                &run.run_id,
                PauseCode::TimeLimit,
                &facts,
                self.home.as_deref(),
                now,
            );
            match paused {
                Ok(outcome) if outcome.newly_paused => {
                    self.log("expire", &run.run_id, "");
                    let key = start_key(&run.run_id, run.start_attempt);
                    self.stop_session(&run.user_id, outcome.conversation_id.as_deref(), &key);
                    let _ = self.store.cancel_run_children(&run.run_id);
                    self.changed(&run.run_id);
                }
                Ok(_) => {}
                Err(error) => self.log("expire_failed", &run.run_id, &error),
            }
        }
    }

    /// Stop the session of every settled Run that still has one open.
    pub(super) fn close_settled(&self) {
        let Ok(unclosed) = self.store.settled_runs_unclosed(ITEMS_PER_PASS) else {
            return;
        };
        for run in unclosed {
            self.log("unclosed", &run.run_id, "");
            let stopped = self
                .sessions
                .agent_stop(&run.user_id, StopTarget::Conversation(&run.conversation_id));
            if let Err(error) = stopped {
                self.log("stop_failed", &run.run_id, &error);
            }
            let _ = self.store.cancel_run_children(&run.run_id);
        }
    }

    /// Starts still open past their own deadline are cancelled, and any session
    /// they made is closed. A start that never finishes cannot hold a slot forever.
    pub(super) fn cancel_orphans(&self) {
        let Ok(keys) = self.store.overdue_starts(self.now_ms(), ITEMS_PER_PASS) else {
            return;
        };
        for key in keys {
            let Ok(Some(request)) = self.store.start_request(&key) else {
                continue;
            };
            self.log("orphan", &key, "");
            let _ = self
                .sessions
                .agent_stop(&request.user_id, StopTarget::Request(&key));
        }
    }

    /// At start, no agent from the last run of Exec is still alive.
    ///
    /// A pursuit that was working is paused as interrupted and never resumed on
    /// its own: only a person decides whether to go on.
    pub(super) fn recover_after_restart(&self) {
        let Ok(running) = self.store.running_loop_runs(200) else {
            return;
        };
        for (user_id, run_id) in running {
            let facts = PauseFacts {
                subject: Some("restarted".to_string()),
                ..PauseFacts::default()
            };
            match self.store.pause_pursuit(
                &user_id,
                &run_id,
                PauseCode::ExecRestarted,
                &facts,
                self.home.as_deref(),
                self.now_ms(),
            ) {
                Ok(outcome) => {
                    self.log("interrupted", &run_id, "");
                    if let Some(conversation) = outcome.conversation_id.as_deref() {
                        let _ = self
                            .sessions
                            .agent_stop(&user_id, StopTarget::Conversation(conversation));
                    }
                    let _ = self.store.cancel_run_children(&run_id);
                    self.changed(&run_id);
                }
                Err(error) => self.log("interrupt_failed", &run_id, &error),
            }
        }
    }

    fn stop_session(&self, user_id: &str, conversation: Option<&str>, request_key: &str) {
        let target = match conversation {
            Some(conversation) => StopTarget::Conversation(conversation),
            None => StopTarget::Request(request_key),
        };
        if let Err(error) = self.sessions.agent_stop(user_id, target) {
            self.log("stop_failed", request_key, &error);
        }
    }
}
