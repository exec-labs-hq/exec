//! Starting agents for admitted Runs: claim a job, submit its frozen launch to
//! the session service, and bind the finished session to the Run.
//!
//! A claimed job stays claimed until its session is bound. The engine renews
//! the lease while the start is open, so a crash makes the job claimable again
//! and the same idempotency key finds the same start.

use exec_domain::auth_session::AccountError;
use exec_domain::loops::failure::{PauseCode, PauseFacts};
use exec_domain::sessions::requirements::harness_display_name;
use exec_domain::sessions::service::StartError;
use exec_domain::sessions::spec::AgentStartSpec;
use exec_domain::store::loops::ClaimedRunJob;
use exec_domain::store::sessions::{StartRequest, StartState, StopTarget};

use super::engine::{start_key, Engine, ENGINE_ID, MAX_PREPARING};

/// Automatic retries of a start that failed for a reason that may pass.
const MAX_START_ATTEMPTS: i64 = 3;
/// Wait before the second and third attempt.
const RETRY_DELAYS_MS: [i64; 2] = [15_000, 60_000];
/// Wait before submitting again when too many starts are open.
const BUSY_DELAY_MS: i64 = 5_000;
type Launch = (AgentStartSpec, String, i64, i64);

impl Engine {
    /// Claim queued Runs, up to the number of starts the engine will prepare at once.
    pub(super) fn claim_checked(&self) -> Result<(), String> {
        let Some(account) = self
            .effects
            .current_account()
            .map_err(|_| "Active account unavailable.".to_string())?
        else {
            return Ok(());
        };
        let user_id = &account.user_id;
        let now = self.now_ms();
        let preparing = self
            .store
            .claimed_run_jobs_for_user(user_id, ENGINE_ID, 50)?
            .len();
        match self.effects.validate(&account) {
            Ok(()) => {}
            Err(AccountError::Unavailable) => return Err("Active account unavailable.".into()),
            Err(_) => return Ok(()),
        }
        self.store.reconcile_run_jobs(user_id, now)?;
        let mut failure = None;
        for _ in preparing..MAX_PREPARING {
            match self.effects.validate(&account) {
                Ok(()) => {}
                Err(AccountError::Unavailable) => {
                    failure.get_or_insert("Active account unavailable.".into());
                    break;
                }
                Err(_) => break,
            }
            match self.store.claim_run_job(user_id, ENGINE_ID, now) {
                Ok(Some(claimed)) => {
                    self.log("claim", &claimed.run.id, "");
                    Self::record_error(&mut failure, self.submit(&claimed));
                }
                Ok(None) => break,
                Err(error) => {
                    failure.get_or_insert(error);
                    break;
                }
            }
        }
        Self::step_result(failure)
    }

    #[cfg(test)]
    pub(super) fn bind(&self) {
        let _ = self.bind_checked();
    }
    pub(super) fn bind_checked(&self) -> Result<(), String> {
        let Some(account) = self
            .effects
            .current_account()
            .map_err(|_| "Active account unavailable.".to_string())?
        else {
            return Ok(());
        };
        let claimed = self
            .store
            .claimed_run_jobs_for_user(&account.user_id, ENGINE_ID, 50)?;
        let mut failure = None;
        for job in claimed {
            match self.effects.validate(&account) {
                Ok(()) => {}
                Err(AccountError::Unavailable) => {
                    failure.get_or_insert("Active account unavailable.".into());
                    break;
                }
                Err(_) => break,
            }
            Self::record_error(&mut failure, self.advance(&job));
        }
        Self::step_result(failure)
    }

    fn launch(&self, claimed: &ClaimedRunJob) -> Result<Option<Launch>, String> {
        let user_id = &claimed.run.user_id;
        let launch = match self.store.run_launch(user_id, &claimed.run.id) {
            Ok(Some(launch)) => launch,
            Ok(None) => {
                self.pause(
                    claimed,
                    PauseCode::InternalError,
                    "the Run has no launch specification",
                )?;
                return Ok(None);
            }
            Err(error) => {
                return Err(error);
            }
        };
        match AgentStartSpec::from_json(&launch.spec_json) {
            Ok(spec) => Ok(Some((
                spec,
                start_key(&claimed.run.id, launch.start_attempt),
                launch.pursuit_deadline_at_ms,
                launch.start_attempt,
            ))),
            Err(_) => {
                self.pause(
                    claimed,
                    PauseCode::InternalError,
                    "the launch specification is not valid",
                )?;
                Ok(None)
            }
        }
    }

    /// Hand the Run's frozen launch to the session service. A receipt comes back
    /// at once, and the session workers do the slow work.
    fn submit(&self, claimed: &ClaimedRunJob) -> Result<(), String> {
        let Some((spec, key, deadline, _)) = self.launch(claimed)? else {
            return Ok(());
        };
        let user_id = &claimed.run.user_id;
        match self.effects.require(user_id) {
            Ok(_) => {}
            Err(AccountError::Unavailable) => return Err("Active account unavailable.".into()),
            Err(_) => return Ok(()),
        }
        match self.sessions.agent_start(user_id, &key, &spec, deadline) {
            Ok(_) => self.changed(&claimed.run.id),
            Err(StartError::Busy) => {
                self.store.defer_run_job(
                    claimed,
                    BUSY_DELAY_MS,
                    false,
                    "Exec is preparing other agents.",
                    self.now_ms(),
                )?;
            }
            Err(StartError::RepositoryUnavailable) => {
                self.pause(
                    claimed,
                    PauseCode::RepositoryUnavailable,
                    "the project was removed",
                )?;
            }
            Err(StartError::Invalid | StartError::TooLarge | StartError::IdempotencyConflict) => {
                self.pause(
                    claimed,
                    PauseCode::InternalError,
                    "the launch could not be submitted",
                )?;
            }
            // The lease runs out and the next pass claims the job again.
            Err(StartError::Storage(error)) => return Err(error),
        }
        Ok(())
    }

    fn advance(&self, claimed: &ClaimedRunJob) -> Result<(), String> {
        let Some((spec, key, _, attempt)) = self.launch(claimed)? else {
            return Ok(());
        };
        match self.store.start_request(&key) {
            // The claim was made, but the process died before the submit.
            Ok(None) => self.submit(claimed)?,
            Ok(Some(request)) => match request.state {
                StartState::Prompted => self.bind_session(claimed, &request)?,
                StartState::Failed => self.start_failed(claimed, &request, &spec, attempt)?,
                _ => {
                    let renewed = self.store.renew_run_job(
                        &claimed.run.id,
                        &claimed.worker_id,
                        claimed.fence,
                        self.now_ms(),
                    )?;
                    if !renewed {
                        self.log("claim_lost", &claimed.run.id, "");
                    }
                }
            },
            Err(error) => return Err(error),
        }
        Ok(())
    }

    fn bind_session(&self, claimed: &ClaimedRunJob, request: &StartRequest) -> Result<(), String> {
        let run_id = &claimed.run.id;
        let user_id = &claimed.run.user_id;
        let bound = self.store.bind_started_run_job(
            user_id,
            run_id,
            &claimed.worker_id,
            claimed.fence,
            &request.thread_id,
            &request.conversation_id,
            self.now_ms(),
        );
        match bound {
            Ok(Some(_)) => {
                // The record is for people reading the work tree. A Run that
                // works is not made to fail because it could not be written.
                if let Err(error) = self.store.materialize_run_artifacts(user_id, run_id) {
                    self.log("record_failed", run_id, &error);
                }
                self.log(
                    "bind",
                    run_id,
                    &format!("conversation={}", request.conversation_id),
                );
                self.changed(run_id);
            }
            // The Run settled or moved on while the session started: do not keep it.
            Ok(None) => {
                self.log("bind_refused", run_id, "");
                self.sessions
                    .agent_stop(user_id, StopTarget::Request(&request.idempotency_key))?;
            }
            Err(error) => return Err(error),
        }
        Ok(())
    }

    /// A failed start is retried when the cause may pass, and pauses the pursuit
    /// when it may not. Whatever the failed start left behind is closed.
    fn start_failed(
        &self,
        claimed: &ClaimedRunJob,
        request: &StartRequest,
        spec: &AgentStartSpec,
        attempt: i64,
    ) -> Result<(), String> {
        let code = request
            .reason_code
            .as_deref()
            .and_then(PauseCode::parse)
            .unwrap_or(PauseCode::InternalError);
        let detail = request
            .reason_detail
            .as_deref()
            .unwrap_or("the start failed");
        if code.retried_before_start() && attempt < MAX_START_ATTEMPTS {
            let delay = RETRY_DELAYS_MS[(attempt.max(1) - 1) as usize % RETRY_DELAYS_MS.len()];
            let deferred = self
                .store
                .defer_run_job(claimed, delay, true, detail, self.now_ms())?;
            if deferred {
                self.log(
                    "retry",
                    &claimed.run.id,
                    &format!("attempt={} code={}", attempt + 1, code.as_str()),
                );
            }
            return Ok(());
        }
        let facts = PauseFacts {
            agent: Some(harness_display_name(&spec.harness_id).to_string()),
            error: Some(detail.to_string()),
            ..PauseFacts::default()
        };
        self.fail(claimed, code, &facts)?;
        self.sessions.agent_stop(
            &claimed.run.user_id,
            StopTarget::Request(&request.idempotency_key),
        )?;
        Ok(())
    }

    /// Pause the pursuit of a claimed Run for a cause Exec found on its own.
    fn pause(&self, claimed: &ClaimedRunJob, code: PauseCode, detail: &str) -> Result<(), String> {
        let facts = PauseFacts {
            error: Some(detail.to_string()),
            ..PauseFacts::default()
        };
        self.fail(claimed, code, &facts)
    }

    fn fail(
        &self,
        claimed: &ClaimedRunJob,
        code: PauseCode,
        facts: &PauseFacts,
    ) -> Result<(), String> {
        match self.store.fail_run_job(claimed, code, facts, self.now_ms()) {
            Ok(true) => {
                self.log("pause", &claimed.run.id, &format!("code={}", code.as_str()));
                self.changed(&claimed.run.id);
            }
            Ok(false) => self.log("claim_lost", &claimed.run.id, ""),
            Err(error) => return Err(error),
        }
        Ok(())
    }
}
