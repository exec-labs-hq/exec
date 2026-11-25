//! Move a person's Plan-mode chat to the regular managed attachment on explicit approval.
use super::super::*;
use crate::exec::plan::{scan::read_plan_file, Meta, PlanDocument, PlanStatus};
use crate::sessions::requirements::supports_exec_mcp;
use crate::store::orchestration::ControlRunRequest;

pub(super) struct PlanApproval {
    pub claim: super::super::send_claim::SendClaim,
    pub binding_generation: i64,
}

/// Recognize an explicit approval with an optional request to continue the plan.
pub(super) fn is_explicit_approval(text: &str) -> bool {
    if text.len() > 120 {
        return false;
    }
    let text = text
        .trim()
        .trim_end_matches(['.', '!'])
        .replace('’', "'")
        .to_ascii_lowercase();
    let text = text.strip_prefix("yes, ").unwrap_or(&text);
    let text = match text.split_once(". ") {
        Some((
            approval,
            "please continue" | "can you please check now and continue building it?",
        )) => approval,
        Some(_) => return false,
        None => text,
    };
    matches!(
        text,
        "approved"
            | "i approve"
            | "i approve this plan"
            | "i approve the plan"
            | "i'm approving this plan"
            | "i am approving this plan"
            | "i'm approving it again"
            | "i am approving it again"
    )
}

pub(super) async fn activate(
    runtime: &Arc<HarnessHostRuntime>,
    tasks: &Arc<TaskService>,
    user: &str,
    conversation: &str,
    caller: Option<&UserMcpCaller>,
    expected: (Option<&str>, Option<&str>, Option<i64>),
) -> Result<Option<PlanApproval>, ServiceError> {
    let Some(caller) = caller.filter(|caller| caller.valid()) else {
        return Ok(None);
    };
    let is_plan = run_ledger({
        let (store, owner, chat) = (
            runtime.store.clone(),
            user.to_owned(),
            conversation.to_owned(),
        );
        move || {
            store
                .has_plan_session(&owner, &chat)
                .map_err(LedgerError::Database)
        }
    })
    .await?;
    if !is_plan {
        return Ok(None);
    }

    let claim = runtime.claim_send(user, conversation).await?;
    let gate = runtime.attachment_gate(user, conversation);
    let _attachment = gate.lock().await;
    let (binding, _admission) = active_binding_with_admission(runtime, user, conversation).await?;
    if binding.native_session_id.is_none() || !supports_exec_mcp(&binding.harness_id) {
        return Ok(None);
    }
    let (harness, model, generation) = expected;
    let attached = runtime
        .current_session_ids(user)?
        .iter()
        .any(|id| id == conversation);
    super::personal_engine_fence::validate_expected(
        runtime,
        user,
        &binding,
        harness,
        model,
        generation.filter(|_| attached),
    )?;
    if !ready_plan(runtime.store.clone(), user, conversation).await? || !caller.valid() {
        return Ok(None);
    }
    let store = runtime.store.clone();
    let (owner, thread, chat) = (
        user.to_owned(),
        binding.thread_id.clone(),
        conversation.to_owned(),
    );
    let control_exists = run_ledger({
        let (store, owner, thread, chat) =
            (store.clone(), owner.clone(), thread.clone(), chat.clone());
        move || {
            store
                .control_run_for_conversation(&owner, &thread, &chat)
                .map(|control| control.is_some())
                .map_err(LedgerError::Database)
        }
    })
    .await?;
    if control_exists {
        return Ok(None);
    }
    if attached {
        super::super::conversation_start::close_failed_startup(runtime, user, conversation).await?;
    }

    let authority = caller.clone();
    run_ledger(move || {
        if !authority.valid() {
            return Err(LedgerError::NotOwned);
        }
        store
            .ensure_control_run(ControlRunRequest {
                user_id: &owner,
                thread_id: &thread,
                conversation_id: &chat,
                objective: "Carry out the approved plan",
                now_ms: chrono::Utc::now().timestamp_millis(),
            })
            .map_err(LedgerError::Database)?;
        Ok(())
    })
    .await?;
    let ready = super::super::resume_prepared::resume_prepared(
        runtime.clone(),
        tasks.clone(),
        user.to_owned(),
        conversation.to_owned(),
        Some(caller.clone()),
        binding,
    )
    .await?;
    Ok(Some(PlanApproval {
        claim,
        binding_generation: ready.binding.binding_generation,
    }))
}

/// The file supplies workflow state only. It cannot authorize an upgrade.
async fn ready_plan(
    store: Arc<Store>,
    user: &str,
    conversation: &str,
) -> Result<bool, ServiceError> {
    let (user, conversation) = (user.to_owned(), conversation.to_owned());
    tokio::task::spawn_blocking(move || {
        let Some(artifacts) = store
            .plan_session_artifacts(&user, &conversation)
            .map_err(|_| ServiceError::internal())?
        else {
            return Ok(false);
        };
        if !super::super::user_mcp_admission::eligible(&store, &user, &conversation)? {
            return Ok(false);
        }
        let directory = Path::new(&artifacts.directory);
        let Some(folder) = directory.file_name().and_then(|name| name.to_str()) else {
            return Ok(false);
        };
        let Ok(text) = read_plan_file(directory, "plan.md") else {
            return Ok(false);
        };
        let Ok(plan) = PlanDocument::parse(folder, "plan.md", &text) else {
            return Ok(false);
        };
        Ok(matches!(plan.meta, Meta::Plan(header)
            if matches!(header.status, PlanStatus::Planned | PlanStatus::Approved | PlanStatus::Building)))
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

#[cfg(test)]
mod tests {
    use super::is_explicit_approval;

    #[test]
    fn only_standalone_approval_phrases_are_admitted() {
        for text in [
            "approved",
            "Approved.",
            "Yes, I’m approving this plan. Please continue.",
            "I'm approving it again.",
            "I’m approving it again. Can you please check now and continue building it?",
        ] {
            assert!(is_explicit_approval(text), "{text}");
        }
        for text in [
            "Approved?",
            "Is this approved?",
            "Don't mark it approved.",
            "\"approved\"",
            "I approve this plan once you fix it.",
            "I'm approving it again if you fix it.",
            "I'm approving it again. Wait for the reviewer first.",
            "Did I say I'm approving it again?",
            "Please continue.",
        ] {
            assert!(!is_explicit_approval(text), "{text}");
        }
    }
}
