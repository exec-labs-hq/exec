//! The effect half of the wake scheduler: start a parent turn when policy
//! says to.
//!
//! Decisions live in `exec_domain::orchestration::wake` and are pure. This
//! module only gathers inputs, asks, and performs. Keeping the split sharp is
//! what makes every branch of the policy testable without a daemon, a
//! database, or a clock.

use exec_domain::harness_host::runtime::send_conversation_text_with_recovery_delegation;
use exec_domain::orchestration::delegation::WorkerDelegationRequest;
use exec_domain::orchestration::wake::{briefing, decide, WakeDecision, WakeReason, WakeSkip};
use exec_domain::store::orchestration::{
    DeliveryStatus, DirectParentWakeCandidate, MailboxEntry, ResultSource, WakeCandidate,
};
use exec_domain::VerifiedPrincipal;

use crate::services::Services;

#[path = "wake/reseat.rs"]
mod reseat;

#[cfg(test)]
#[path = "wake/reseat_regression_tests.rs"]
mod reseat_regression_tests;
#[cfg(test)]
#[path = "wake/test_support.rs"]
mod test_support;

/// Active runs examined per pass.
///
/// A bound, not a target. The pass holds no lock between runs, but an
/// unbounded sweep on a machine with many runs would still make one tick
/// arbitrarily long.
const MAX_RUNS_PER_PASS: i64 = 32;
/// Direct-parent mailbox candidates examined per pass. This is intentionally
/// bounded separately from legacy run-level candidates so a wide tree cannot
/// turn one heartbeat into an unbounded sequence of conversation sends.
const MAX_DIRECT_PARENTS_PER_PASS: i64 = 32;
/// Parent turns must stay small even when a long-running plan has accumulated
/// a large mailbox.  Remaining entries are delivered in later paced turns.
const MAX_PARENT_UPDATES_PER_TURN: i64 = 12;
const MAX_PARENT_UPDATE_SCALARS: usize = 1_200;

fn skip_label(skip: WakeSkip) -> &'static str {
    match skip {
        WakeSkip::NothingOutstanding => "nothing_outstanding",
        WakeSkip::ParentBusy => "parent_busy",
        WakeSkip::ParentUnavailable => "parent_unavailable",
        WakeSkip::CoolingDown => "cooling_down",
        WakeSkip::Debouncing => "debouncing",
        WakeSkip::NoMilestone => "no_milestone",
        WakeSkip::AwaitingHuman => "awaiting_human",
    }
}

/// One scheduler pass over every active run.
///
/// Never returns an error. A scheduler that can fail a tick is a scheduler
/// that can stop running, and the whole point of the heartbeat is that it
/// cannot. A failure on one run is recorded and the pass moves on.
pub fn pump_wakes(services: &Services) {
    let now_ms = services.now_ms();
    // An accepted stop command must recover even when no user action or new
    // child mail arrives after a daemon restart.
    super::lifecycle::pump_stop_operations(services);
    // Questions are durable worker state, so timeout recovery belongs to the
    // heartbeat rather than to a UI read or a future parent action. One bad
    // row cannot prevent the ordinary wake sweep from running.
    match services.store.expire_worker_questions(now_ms) {
        Ok(expired) => {
            for question in expired {
                exec_domain::orchestration::events::notify_changed_with_sink(
                    services.events.as_ref(),
                    &question.thread_id,
                );
            }
        }
        Err(_) => {
            // A failed sweep must be visible. Suppressing it would leave
            // waiting workers stranded until a later incidental recovery.
            eprintln!("[execd] worker question expiration sweep failed");
        }
    }
    let Ok(candidates) = services.store.wake_candidates(MAX_RUNS_PER_PASS, now_ms) else {
        return;
    };
    for candidate in candidates {
        let decision = decide(&candidate.inputs);
        // An unanchored run has no measurable elapsed time yet. Start its
        // clock and judge it next pass; deciding now would compare against a
        // synthetic "woken just now" and debounce for ever.
        //
        // A missing parent is different. No amount of elapsed time can make
        // it able to receive a turn, and a person pressing Continue expects
        // the scheduler to begin recovery in that same pass.
        if !candidate.anchored && !matches!(decision, WakeDecision::Wake(WakeReason::ParentGone)) {
            if candidate.inputs.has_outstanding_work {
                let _ = services.store.anchor_parent_wake(&candidate.run_id, now_ms);
            }
            continue;
        }
        match decision {
            // Reaching the ceiling is not an ordinary skip. It is a state
            // the run stays in, and a person has to see it, so it is
            // recorded as a pause and announced once.
            WakeDecision::Skip(WakeSkip::AwaitingHuman) => {
                if services
                    .store
                    .pause_parent_wakes(&candidate.run_id, now_ms)
                    .unwrap_or(false)
                {
                    exec_domain::orchestration::events::notify_changed_with_sink(
                        services.events.as_ref(),
                        &candidate.thread_id,
                    );
                }
            }
            WakeDecision::Skip(skip) => {
                let _ = services.store.record_parent_wake_skip(
                    &candidate.run_id,
                    skip_label(skip),
                    now_ms,
                );
            }
            WakeDecision::Wake(reason) => wake_parent(services, &candidate, reason, now_ms),
        }
    }
    pump_direct_parent_wakes(services, now_ms);
}

/// Wake file-control orchestrators from mail written by their direct children.
///
/// Legacy Runs remain on the original run-level scheduler. A control Run has
/// a durable root and uses this path exclusively, which is what keeps a
/// grandchild report out of the root conversation until its parent summarizes
/// it.
fn pump_direct_parent_wakes(services: &Services, now_ms: i64) {
    let Ok(candidates) = services
        .store
        .direct_parent_wake_candidates(MAX_DIRECT_PARENTS_PER_PASS)
    else {
        return;
    };
    for candidate in candidates {
        if !direct_parent_ready(&candidate, now_ms) {
            continue;
        }
        wake_direct_parent(services, &candidate, now_ms);
    }
}

/// Decide whether one direct parent should be resumed now.
///
/// Eligibility is driven by event identity, not cardinality. The candidate
/// query only ever returns mail whose `acknowledged_at_ms` is still null, and
/// each entry is acknowledged by its immutable `entry_id` once the parent has
/// consumed it. So the mere presence of a candidate means the parent has
/// unconsumed child events and must eventually be resumed.
///
/// This is what corrects the ABA wake-loss defect: a parent that acknowledged
/// two start notices and then received two different final reports has the
/// same unread count as at its previous wake, yet it has genuinely new work.
/// Comparing the current count to the count at the last wake would leave it
/// asleep. The cooldown below only paces retries between waves; it never
/// decides eligibility on its own, and wall-clock time alone never wakes a
/// parent that has no unconsumed mail.
fn direct_parent_ready(candidate: &DirectParentWakeCandidate, now_ms: i64) -> bool {
    if candidate.conversation_id.is_none()
        || !matches!(
            candidate.conversation_state.as_deref(),
            Some("idle") | Some("ready")
        )
    {
        return false;
    }
    // Debounce a burst of near-simultaneous child writes so one turn carries
    // them together instead of one turn per message.
    if now_ms.saturating_sub(candidate.oldest_mail_at_ms).max(0)
        < exec_domain::orchestration::wake::WAKE_DEBOUNCE_MS
    {
        return false;
    }
    match candidate.last_wake_at_ms {
        None => true,
        Some(last_wake_at_ms) => {
            now_ms.saturating_sub(last_wake_at_ms).max(0)
                >= exec_domain::orchestration::wake::WAKE_COOLDOWN_MS
        }
    }
}

/// Send one bounded direct-child page to one orchestrator.
///
/// The durable wake is written before the send to keep crash duplication
/// bounded. On a successful send each delivered entry is acknowledged by its
/// immutable entry_id, which removes it from future candidacy. A failed send
/// leaves the page unacknowledged, so the same page is retried after the
/// normal cooldown rather than lost.
fn wake_direct_parent(services: &Services, candidate: &DirectParentWakeCandidate, now_ms: i64) {
    let Some(conversation_id) = candidate.conversation_id.clone() else {
        return;
    };
    let entries = match services.store.mailbox_drain_for_direct_parent(
        &candidate.run_id,
        &candidate.parent_worker_id,
        MAX_PARENT_UPDATES_PER_TURN,
        now_ms,
    ) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    if entries.is_empty()
        || services
            .store
            .record_direct_parent_wake(
                &candidate.run_id,
                &candidate.parent_worker_id,
                candidate.pending_mail,
                now_ms,
            )
            .is_err()
    {
        return;
    }

    let run_dir = match services.store.prepare_file_channel_worker_directory(
        &candidate.user_id,
        &candidate.run_id,
        &candidate.parent_worker_id,
    ) {
        Ok(directory) => directory,
        Err(_) => return retry_direct_parent_wake(services, candidate, now_ms),
    };
    let delegation = match services.delegations.file_worker_environment(
        services.store.as_ref(),
        VerifiedPrincipal {
            user_id: candidate.user_id.clone(),
            organization_id: None,
            organization_role: None,
        },
        WorkerDelegationRequest {
            user_id: candidate.user_id.clone(),
            worker_id: candidate.parent_worker_id.clone(),
            generation: candidate.generation,
            run_id: candidate.run_id.clone(),
            run_dir,
            thread_id: candidate.thread_id.clone(),
            parent_conversation_id: conversation_id.clone(),
            conversation_id: Some(conversation_id.clone()),
            may_delegate: true,
        },
    ) {
        Ok(delegation) => delegation,
        Err(_) => return retry_direct_parent_wake(services, candidate, now_ms),
    };
    let text = direct_parent_turn_text(services, &entries);
    let sent = services
        .runtime
        .block_on(send_conversation_text_with_recovery_delegation(
            services.harness.clone(),
            services.tasks.clone(),
            candidate.user_id.clone(),
            conversation_id,
            text,
            None,
            Some(delegation),
        ));
    if sent.is_err() {
        return retry_direct_parent_wake(services, candidate, now_ms);
    }
    for entry in &entries {
        if services
            .store
            .mailbox_acknowledge_entry(&entry.worker_id, entry.generation, &entry.entry_id, now_ms)
            .is_err()
        {
            eprintln!("[execd] direct parent wake could not acknowledge a worker update");
        }
    }
    exec_domain::orchestration::events::notify_changed_with_sink(
        services.events.as_ref(),
        &candidate.thread_id,
    );
}

/// Re-arm a failed direct-parent delivery.
///
/// The failed page is still unacknowledged, so it remains a candidate. This
/// only refreshes the coalescing record so the retry is paced by the normal
/// cooldown instead of firing on the very next pass. Eligibility itself comes
/// from the surviving unacknowledged entries, not from this recorded count.
fn retry_direct_parent_wake(
    services: &Services,
    candidate: &DirectParentWakeCandidate,
    now_ms: i64,
) {
    let _ = services.store.record_direct_parent_wake(
        &candidate.run_id,
        &candidate.parent_worker_id,
        candidate.pending_mail,
        now_ms,
    );
}

fn direct_parent_turn_text(services: &Services, entries: &[MailboxEntry]) -> String {
    let mut text = format!(
        "Direct worker updates: {} pending. Review the updates below and continue the area you own.",
        entries.len()
    );
    text.push_str("\n\nWorker updates:\n");
    for entry in entries {
        text.push_str("- ");
        text.push_str(&render_parent_update(services, entry));
        text.push('\n');
    }
    text
}

/// Record the wake, then start the turn.
///
/// Deliberately in that order. Recording first means a send that fails costs
/// one skipped cycle, and the heartbeat picks it up later. Sending first
/// would mean a crash between the two leaves the wake unrecorded and
/// immediately repeatable, which is the loop the budget exists to prevent.
fn wake_parent(services: &Services, candidate: &WakeCandidate, reason: WakeReason, now_ms: i64) {
    if services
        .store
        .record_parent_wake(
            &candidate.run_id,
            candidate.counts.pending_mail,
            candidate.counts.stalled,
            now_ms,
        )
        .is_err()
    {
        return;
    }

    if reason == WakeReason::ParentGone {
        reseat::reseat_parent(services, candidate, now_ms);
        return;
    }

    // The parent may run inside the same sandbox as its workers.  Deliver the
    // durable mailbox into its turn instead of asking it to use execctl to
    // pull state through a path that the sandbox can deny.
    let entries = match services.store.mailbox_drain_for_parent(
        &candidate.run_id,
        MAX_PARENT_UPDATES_PER_TURN,
        now_ms,
    ) {
        Ok(entries) => entries,
        Err(_) => {
            let _ = services
                .store
                .retain_parent_wake_page(&candidate.run_id, 1, now_ms);
            let _ = services.store.record_parent_wake_skip(
                &candidate.run_id,
                "parent_mail_read_failed",
                now_ms,
            );
            eprintln!("[execd] parent wake could not read worker updates");
            return;
        }
    };

    // The current daemon owns delegation credentials. Passing this only to the
    // connection step means an already-live parent keeps its native session,
    // while a post-crash parent gets a new process with a valid capability.
    let delegation = match services.delegations.issue_root(
        VerifiedPrincipal {
            user_id: candidate.user_id.clone(),
            organization_id: None,
            organization_role: None,
        },
        candidate.thread_id.clone(),
        candidate.parent_conversation_id.clone(),
    ) {
        Ok(delegation) => delegation,
        Err(error) => {
            let _ = services.store.record_parent_wake_skip(
                &candidate.run_id,
                &format!("delegation_refresh_failed:{}", error.code),
                now_ms,
            );
            return;
        }
    };
    let text = parent_turn_text(services, candidate, reason, &entries);
    let sent = services
        .runtime
        .block_on(send_conversation_text_with_recovery_delegation(
            services.harness.clone(),
            services.tasks.clone(),
            candidate.user_id.clone(),
            candidate.parent_conversation_id.clone(),
            text,
            None,
            Some(delegation),
        ));
    if let Err(error) = sent {
        // The parent could not be given a turn. The wake is already spent, so
        // this cannot spin; the next heartbeat tries again. Recorded so a
        // silent run can be explained afterwards.
        let _ = services.store.record_parent_wake_skip(
            &candidate.run_id,
            &format!("send_failed:{}", error.code),
            now_ms,
        );
        return;
    }
    for entry in &entries {
        if services
            .store
            .mailbox_acknowledge_entry(&entry.worker_id, entry.generation, &entry.entry_id, now_ms)
            .is_err()
        {
            // The message was accepted by the parent, but a later duplicate
            // is safer than silently losing a durable mailbox entry.
            eprintln!("[execd] parent wake could not acknowledge a worker update");
        }
    }
    match services
        .store
        .mailbox_unacknowledged_count_for_run(&candidate.run_id)
    {
        Ok(remaining) => {
            let _ = services
                .store
                .retain_parent_wake_page(&candidate.run_id, remaining, now_ms);
        }
        Err(_) => eprintln!("[execd] parent wake could not count remaining worker updates"),
    }
    exec_domain::orchestration::events::notify_changed_with_sink(
        services.events.as_ref(),
        &candidate.thread_id,
    );
}

fn parent_turn_text(
    services: &Services,
    candidate: &WakeCandidate,
    reason: WakeReason,
    entries: &[MailboxEntry],
) -> String {
    let mut text = briefing(&candidate.counts, reason);
    let updates = entries
        .iter()
        .map(|entry| render_parent_update(services, entry))
        .collect::<Vec<_>>();
    if updates.is_empty() {
        return text;
    }
    text.push_str("\n\nWorker updates:\n");
    for update in updates {
        text.push_str("- ");
        text.push_str(&update);
        text.push('\n');
    }
    text
}

fn render_parent_update(services: &Services, entry: &MailboxEntry) -> String {
    let delivery = services
        .store
        .worker_delivery_status(&entry.worker_id, entry.generation)
        .ok();
    render_parent_update_from_delivery(entry, delivery.as_ref())
}

fn render_parent_update_from_delivery(
    entry: &MailboxEntry,
    delivery: Option<&DeliveryStatus>,
) -> String {
    let payload = bounded_text(&entry.payload_text);
    match entry.kind.as_str() {
        "report" => {
            let summary = delivery
                .and_then(|value| value.current_report_summary.as_deref())
                .map(bounded_text)
                .unwrap_or(payload);
            let label = match delivery.map(|value| value.result_source) {
                Some(ResultSource::Fallback) => "Captured final answer",
                Some(ResultSource::Explicit) => "Worker report",
                _ => "Worker update",
            };
            format!("{label} from {}: {summary}", entry.worker_id)
        }
        "question" => format!("Question from {}: {payload}", entry.worker_id),
        "terminal" => format!("Worker {}: {payload}", entry.worker_id),
        "started" => format!("Worker {} started: {payload}", entry.worker_id),
        "progress" => format!("Progress from {}: {payload}", entry.worker_id),
        _ => format!("Update from {}: {payload}", entry.worker_id),
    }
}

fn bounded_text(value: &str) -> String {
    if value.chars().count() <= MAX_PARENT_UPDATE_SCALARS {
        return value.to_string();
    }
    let marker = " [truncated]";
    let retained = MAX_PARENT_UPDATE_SCALARS.saturating_sub(marker.chars().count());
    format!(
        "{}{}",
        value.chars().take(retained).collect::<String>(),
        marker
    )
}

#[cfg(test)]
#[path = "wake/tests.rs"]
#[rustfmt::skip]
mod tests;
