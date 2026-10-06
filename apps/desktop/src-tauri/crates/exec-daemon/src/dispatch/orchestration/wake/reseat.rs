//! Recovery of a durable Run whose original parent conversation is gone.

use std::path::Path;

use exec_domain::exec::runs::reseat::read_reseat_prompt;
use exec_domain::harness_host::runtime::{
    close_conversation_for_archive, create_thread_conversation_with_id, send_conversation_text,
};
use exec_domain::store::orchestration::{ReseatProfile, WakeCandidate};
use exec_domain::VerifiedPrincipal;

use crate::services::Services;

/// Replace a lost parent from the Run's durable record.
///
/// The scheduler already charged one autonomous wake before it calls here.
/// That order means a failed native session, a corrupt record, or a lost CAS
/// cannot create an unbounded recovery loop.
pub(super) fn reseat_parent(services: &Services, candidate: &WakeCandidate, now_ms: i64) {
    let Some(profile) = load_profile(services, candidate, now_ms) else {
        return;
    };
    let Some(prompt) = load_prompt(services, candidate, &profile, now_ms) else {
        return;
    };
    let Some(harness_id) = profile
        .parent_harness_id
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    else {
        record_skip(services, candidate, "reseat_missing_profile", now_ms);
        return;
    };

    let conversation_id = uuid::Uuid::new_v4().to_string();
    let principal = VerifiedPrincipal {
        user_id: profile.user_id.clone(),
        organization_id: None,
        organization_role: None,
    };
    let delegation = match services.delegations.issue_root(
        principal,
        profile.thread_id.clone(),
        conversation_id.clone(),
    ) {
        Ok(environment) => environment,
        Err(error) => {
            record_failure(
                services,
                candidate,
                "reseat_authority_failed",
                &error.code,
                now_ms,
            );
            return;
        }
    };
    let created = services
        .runtime
        .block_on(create_thread_conversation_with_id(
            services.harness.clone(),
            services.tasks.clone(),
            profile.user_id.clone(),
            profile.thread_id.clone(),
            harness_id.to_string(),
            profile.parent_model_id.clone(),
            profile.title.clone(),
            conversation_id.clone(),
            Some(delegation),
            None,
        ));
    if let Err(error) = created {
        record_failure(
            services,
            candidate,
            "reseat_create_failed",
            &error.code,
            now_ms,
        );
        return;
    }

    let moved = services.store.reseat_run_parent(
        &profile.user_id,
        &profile.run_id,
        &profile.parent_conversation_id,
        &conversation_id,
        now_ms,
    );
    let run = match moved {
        Ok(Some(run)) => run,
        Ok(None) => {
            close_replacement(services, &profile, &conversation_id);
            record_skip(services, candidate, "reseat_lost_race", now_ms);
            return;
        }
        Err(_) => {
            close_replacement(services, &profile, &conversation_id);
            record_skip(services, candidate, "reseat_store_failed", now_ms);
            return;
        }
    };

    if services
        .store
        .append_reseat_run_journal(&profile.user_id, &run.id)
        .is_err()
    {
        close_replacement(services, &profile, &conversation_id);
        record_skip(services, candidate, "reseat_journal_failed", now_ms);
        return;
    }
    if let Err(error) = services.runtime.block_on(send_conversation_text(
        services.harness.clone(),
        services.tasks.clone(),
        profile.user_id.clone(),
        conversation_id.clone(),
        prompt,
        None,
    )) {
        close_replacement(services, &profile, &conversation_id);
        record_failure(
            services,
            candidate,
            "reseat_send_failed",
            &error.code,
            now_ms,
        );
        return;
    }
    exec_domain::orchestration::events::notify_changed_with_sink(
        services.events.as_ref(),
        &candidate.thread_id,
    );
}

fn load_profile(
    services: &Services,
    candidate: &WakeCandidate,
    now_ms: i64,
) -> Option<ReseatProfile> {
    match services.store.reseat_profile(
        &candidate.user_id,
        &candidate.run_id,
        &candidate.parent_conversation_id,
    ) {
        Ok(Some(profile)) => Some(profile),
        Ok(None) => {
            record_skip(services, candidate, "reseat_scope_changed", now_ms);
            None
        }
        Err(_) => {
            record_skip(services, candidate, "reseat_profile_failed", now_ms);
            None
        }
    }
}

fn load_prompt(
    services: &Services,
    candidate: &WakeCandidate,
    profile: &ReseatProfile,
    now_ms: i64,
) -> Option<String> {
    let read = || {
        read_reseat_prompt(
            Path::new(&profile.worktree_path),
            profile.record_base(),
            &profile.run_id,
        )
    };
    let prompt = match read() {
        Ok(prompt) => Ok(prompt),
        // A Run admitted before its record moved, or whose record was removed
        // with its worktree, still has its brief in the database. Rebuild the
        // record from it once, then read it back like any other.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => services
            .store
            .materialize_run_artifacts(&profile.user_id, &profile.run_id)
            .map_err(|_| error)
            .and_then(|()| read()),
        Err(error) => Err(error),
    };
    match prompt {
        Ok(prompt) => Some(prompt),
        Err(_) => {
            record_skip(services, candidate, "reseat_record_unavailable", now_ms);
            None
        }
    }
}

fn close_replacement(services: &Services, profile: &ReseatProfile, conversation_id: &str) {
    let _ = services.runtime.block_on(close_conversation_for_archive(
        services.harness.clone(),
        profile.user_id.clone(),
        conversation_id.to_string(),
    ));
}

fn record_failure(
    services: &Services,
    candidate: &WakeCandidate,
    prefix: &str,
    code: &str,
    now_ms: i64,
) {
    record_skip(services, candidate, &format!("{prefix}:{code}"), now_ms);
}

fn record_skip(services: &Services, candidate: &WakeCandidate, reason: &str, now_ms: i64) {
    let _ = services
        .store
        .record_parent_wake_skip(&candidate.run_id, reason, now_ms);
}
