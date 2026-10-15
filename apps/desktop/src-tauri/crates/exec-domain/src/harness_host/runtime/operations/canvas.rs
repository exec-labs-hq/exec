//! Native-only Canvas stream operations (contracts 12.4.1 and 12.4.2): strict DTOs and entry points.
//!
//! Every DTO denies unknown keys, so a renderer-style `worktree_path`, `user_id`, `actor`,
//! `session_id` on create or `mcp_token` is a decode error. None derives a `Debug` that can print a
//! token: no DTO carries one.

use serde::{Deserialize, Serialize};

use super::super::canvas_control::close_canvas_session;
use super::super::canvas_live::{respond_canvas_session, send_canvas_session_text};
use super::super::canvas_open::{open_canvas_session, CanvasOpenRequest};
use super::super::canvas_types::{
    require_canvas_eligible, CanvasEffectGate, CanvasRetained, CanvasStartControl,
};
use super::super::*;
use crate::auth_session::AccountLease;
use crate::SubscriberId;

const MAX_IDENTITY: usize = 512;
const MAX_EPOCH: u64 = 9_007_199_254_740_991;
const MAX_BUDGET_MS: u32 = 42_000;
const MAX_RESPONSE_BYTES: usize = 16 * 1024;

fn invalid_request() -> ServiceError {
    ServiceError::new("invalid_request", "This canvas request is invalid.", false)
}

fn identity(value: &str, maximum: usize) -> Result<(), ServiceError> {
    if value.trim().is_empty() || value.len() > maximum {
        return Err(invalid_request());
    }
    Ok(())
}

fn epoch(value: u64) -> Result<(), ServiceError> {
    if value == 0 || value > MAX_EPOCH {
        return Err(invalid_request());
    }
    Ok(())
}

fn scope(
    thread_id: &str,
    project_id: &str,
    run_id: &str,
    account_epoch: u64,
) -> Result<(), ServiceError> {
    identity(thread_id, MAX_IDENTITY)?;
    identity(project_id, MAX_IDENTITY)?;
    identity(run_id, MAX_IDENTITY)?;
    epoch(account_epoch)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct StudioCanvasHarnessCreate {
    pub thread_id: String,
    pub project_id: String,
    pub run_id: String,
    pub account_epoch: u64,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub budget_ms: u32,
}

impl StudioCanvasHarnessCreate {
    pub fn validate(&self) -> Result<(), ServiceError> {
        scope(
            &self.thread_id,
            &self.project_id,
            &self.run_id,
            self.account_epoch,
        )?;
        identity(&self.harness_id, 128)?;
        if self
            .model_id
            .as_deref()
            .is_some_and(|model| model.is_empty() || model.len() > 256)
            || self.budget_ms == 0
            || self.budget_ms > MAX_BUDGET_MS
        {
            return Err(invalid_request());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct StudioCanvasHarnessSend {
    pub thread_id: String,
    pub project_id: String,
    pub run_id: String,
    pub account_epoch: u64,
    pub session_id: String,
    pub text: String,
    pub effort: Option<String>,
}

impl StudioCanvasHarnessSend {
    pub fn validate(&self) -> Result<(), ServiceError> {
        scope(
            &self.thread_id,
            &self.project_id,
            &self.run_id,
            self.account_epoch,
        )?;
        identity(&self.session_id, MAX_IDENTITY)?;
        if self.text.trim().is_empty() {
            return Err(ServiceError::new(
                "empty_request",
                "Enter what you want changed before sending it.",
                false,
            ));
        }
        if self.text.len() > crate::store::ledger::MAX_TEXT_BYTES {
            return Err(ServiceError::new(
                "request_too_large",
                "This request is too large to send as one message.",
                false,
            ));
        }
        validate_effort(self.effort.as_deref())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct StudioCanvasHarnessRespond {
    pub thread_id: String,
    pub project_id: String,
    pub run_id: String,
    pub account_epoch: u64,
    pub session_id: String,
    pub native_request_id: String,
    pub response: serde_json::Value,
}

impl StudioCanvasHarnessRespond {
    pub fn validate(&self) -> Result<(), ServiceError> {
        scope(
            &self.thread_id,
            &self.project_id,
            &self.run_id,
            self.account_epoch,
        )?;
        identity(&self.session_id, MAX_IDENTITY)?;
        identity(&self.native_request_id, 256)?;
        let bytes = serde_json::to_vec(&self.response).map_err(|_| invalid_request())?;
        if !self.response.is_object() || bytes.len() > MAX_RESPONSE_BYTES {
            return Err(invalid_request());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct StudioCanvasHarnessClose {
    pub thread_id: String,
    pub project_id: String,
    pub run_id: String,
    /// CLOSE ONLY: the binding's CAPTURED epoch (native `RunBinding.account_epoch`), never the
    /// current lease epoch.
    pub account_epoch: u64,
    pub session_id: String,
}

impl StudioCanvasHarnessClose {
    pub fn validate(&self) -> Result<(), ServiceError> {
        scope(
            &self.thread_id,
            &self.project_id,
            &self.run_id,
            self.account_epoch,
        )?;
        identity(&self.session_id, MAX_IDENTITY)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct StudioCanvasHarnessReady {
    pub ready: SessionReadyResult,
    pub run_id: String,
    pub account_epoch: u64,
}

pub struct CanvasCall {
    pub account: AccountLease,
    pub subscriber: SubscriberId,
    pub control: CanvasStartControl,
    pub gate: CanvasEffectGate,
}

/// validate, eligibility, worktree, open: the order matters (eligibility before any store read).
pub async fn studio_canvas_harness_create(
    runtime: Arc<HarnessHostRuntime>,
    call: CanvasCall,
    args: StudioCanvasHarnessCreate,
) -> Result<StudioCanvasHarnessReady, ServiceError> {
    args.validate()?;
    require_canvas_eligible(&args.harness_id)?;
    let worktree_path = owned_document_worktree(
        runtime.store.clone(),
        call.account.user_id.clone(),
        args.thread_id.clone(),
    )
    .await?;
    let account_epoch = call.account.epoch;
    let ready = open_canvas_session(
        runtime,
        CanvasOpenRequest {
            account: call.account,
            subscriber: call.subscriber,
            thread_id: args.thread_id,
            project_id: args.project_id,
            run_id: args.run_id.clone(),
            harness_id: args.harness_id,
            model_id: args.model_id,
            worktree_path,
            control: call.control,
            gate: call.gate,
        },
    )
    .await?;
    Ok(StudioCanvasHarnessReady {
        ready,
        run_id: args.run_id,
        account_epoch,
    })
}

fn acknowledged(session_id: String) -> AcknowledgedResult {
    AcknowledgedResult {
        op: "acknowledged".into(),
        session_id: Some(session_id),
    }
}

/// A live effect: the daemon already required `lease.epoch == args.account_epoch`.
pub async fn studio_canvas_harness_send(
    runtime: Arc<HarnessHostRuntime>,
    account: AccountLease,
    args: StudioCanvasHarnessSend,
) -> Result<AcknowledgedResult, ServiceError> {
    args.validate()?;
    send_canvas_session_text(
        runtime,
        &account,
        &args.thread_id,
        &args.project_id,
        &args.run_id,
        &args.session_id,
        args.text,
        args.effort,
    )
    .await?;
    Ok(acknowledged(args.session_id))
}

pub async fn studio_canvas_harness_respond(
    runtime: Arc<HarnessHostRuntime>,
    account: AccountLease,
    args: StudioCanvasHarnessRespond,
) -> Result<AcknowledgedResult, ServiceError> {
    args.validate()?;
    respond_canvas_session(
        runtime,
        &account,
        &args.thread_id,
        &args.project_id,
        &args.run_id,
        &args.session_id,
        args.native_request_id,
        args.response,
    )
    .await
}

/// Cleanup is not a live effect: no `AccountLease`, no principal minted. The daemon authenticated the
/// USER only; the epoch is the binding's captured one carried in the DTO.
pub async fn studio_canvas_harness_close(
    runtime: Arc<HarnessHostRuntime>,
    authenticated_user: String,
    args: StudioCanvasHarnessClose,
) -> Result<AcknowledgedResult, ServiceError> {
    args.validate()?;
    let retained = CanvasRetained {
        user_id: authenticated_user.clone(),
        account_epoch: args.account_epoch,
        thread_id: args.thread_id,
        project_id: args.project_id,
        run_id: args.run_id,
        session_id: args.session_id.clone(),
    };
    close_canvas_session(runtime, &authenticated_user, &retained).await?;
    Ok(acknowledged(args.session_id))
}
