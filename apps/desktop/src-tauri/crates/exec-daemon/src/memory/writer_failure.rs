//! Maps every way a lesson writer can fail onto the short, closed reason set
//! the Memory page shows. Nothing here keeps agent output: text is only
//! inspected to choose a reason and is dropped.

use std::sync::Arc;

use exec_domain::harness_host::protocol::{HarnessInventoryItem, HarnessReadiness};
use exec_domain::harness_host::runtime::operations::discovery::promoted_writer_permitted;
use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_domain::operation::process::{ProcessFailure, ProcessFailureKind};
use exec_domain::reliability::ServiceError;
use exec_domain::terminal_agents::{
    REASON_DEFINITION_UNAVAILABLE, REASON_DISABLED, REASON_NOT_FOUND, REASON_NO_HEADLESS,
    REASON_UNSUPPORTED_PLATFORM, TERMINAL_AGENT_ERROR_PREFIX,
};
use exec_memory_protocol::WriterUnavailable;

/// Why a managed coding agent cannot run for a lesson writer, or `None` when
/// it is ready. An agent with no managed opt-in is still allowed when it is a
/// promoted curated agent the user did not turn off: the saved route is the
/// opt-in for this private writer, and nothing is written to enablement.
pub(super) async fn from_inventory(
    runtime: Arc<HarnessHostRuntime>,
    user_id: &str,
    item: &HarnessInventoryItem,
) -> Option<WriterUnavailable> {
    writer_unavailable(
        runtime,
        user_id,
        &item.harness_id.0,
        item.enabled,
        &item.readiness,
    )
    .await
}

pub(super) async fn writer_unavailable(
    runtime: Arc<HarnessHostRuntime>,
    user_id: &str,
    harness_id: &str,
    enabled: Option<bool>,
    readiness: &HarnessReadiness,
) -> Option<WriterUnavailable> {
    if enabled == Some(false)
        && !promoted_writer_permitted(runtime, user_id.to_owned(), harness_id.to_owned()).await
    {
        return Some(WriterUnavailable::Disabled);
    }
    match readiness {
        HarnessReadiness::Ready => None,
        HarnessReadiness::NotInstalled => Some(WriterUnavailable::NotInstalled),
        HarnessReadiness::NeedsSignIn => Some(WriterUnavailable::SignedOut),
        HarnessReadiness::Incompatible | HarnessReadiness::Error => Some(WriterUnavailable::Failed),
    }
}

/// Why a terminal agent could not be resolved into a launch.
pub(super) fn from_terminal_resolution(error: &ServiceError) -> WriterUnavailable {
    let reason = error
        .code
        .strip_prefix(TERMINAL_AGENT_ERROR_PREFIX)
        .unwrap_or_default();
    match reason {
        REASON_DISABLED => WriterUnavailable::Disabled,
        REASON_NOT_FOUND => WriterUnavailable::NotInstalled,
        REASON_NO_HEADLESS | REASON_DEFINITION_UNAVAILABLE | REASON_UNSUPPORTED_PLATFORM => {
            WriterUnavailable::Unsupported
        }
        _ => WriterUnavailable::Failed,
    }
}

/// Why a one-shot terminal run did not produce an answer.
pub(super) fn from_process_failure(failure: &ProcessFailure) -> WriterUnavailable {
    match failure.kind {
        ProcessFailureKind::InactivityTimeout | ProcessFailureKind::HardTimeout => {
            WriterUnavailable::TimedOut
        }
        // The program was resolved a moment ago, so it vanished or lost its
        // executable bit in between.
        ProcessFailureKind::Spawn => WriterUnavailable::NotInstalled,
        ProcessFailureKind::Exit => failure
            .output
            .as_ref()
            .and_then(|output| {
                // Errors go to stderr. Stdout may echo the story, so it is
                // only read when stderr said nothing at all.
                let text = if output.stderr.trim().is_empty() {
                    &output.stdout
                } else {
                    &output.stderr
                };
                from_agent_text(text)
            })
            .unwrap_or(WriterUnavailable::Failed),
        ProcessFailureKind::Cancelled | ProcessFailureKind::Termination => {
            WriterUnavailable::Failed
        }
    }
}

/// Reads an agent's own failure text for the two causes a person can fix.
///
/// Only whole phrases the vendors print are matched. A single word such as
/// "login" or "quota" also appears in unrelated errors and in text an agent
/// echoes back, and a wrong label sends the person to the wrong fix. Credits
/// are checked first because their messages also mention an account. Anything
/// else stays `None`, which callers report as a plain failure.
pub(super) fn from_agent_text(text: &str) -> Option<WriterUnavailable> {
    const NO_CREDITS: &[&str] = &[
        "insufficient credits",
        "insufficient_quota",
        "out of credits",
        "no credits",
        "purchase more credits",
        "exceeded your current quota",
        "quota exceeded",
        "usage limit",
        "payment required",
    ];
    const SIGNED_OUT: &[&str] = &[
        "not signed in",
        "not logged in",
        "not authenticated",
        "please sign in",
        "please log in",
        "sign in to continue",
        "log in to continue",
        "/login",
        "no auth type",
        "no access token",
        "no model configured",
        "authentication required",
        "authentication failed",
        "unauthorized",
        "invalid api key",
        "missing api key",
    ];
    let text = text.to_ascii_lowercase();
    let mentions = |needles: &[&str]| needles.iter().any(|needle| text.contains(needle));
    if mentions(NO_CREDITS) {
        Some(WriterUnavailable::NoCredits)
    } else if mentions(SIGNED_OUT) {
        Some(WriterUnavailable::SignedOut)
    } else {
        None
    }
}

#[cfg(test)]
#[path = "writer_failure_enablement_tests.rs"]
mod enablement_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use exec_domain::operation::process::ProcessOutput;
    use exec_domain::terminal_agents::agent_error;

    fn failure(kind: ProcessFailureKind, stderr: &str) -> ProcessFailure {
        ProcessFailure {
            kind,
            error: Box::new(ServiceError::internal()),
            output: Some(ProcessOutput {
                exit_code: Some(1),
                stdout: String::new(),
                stderr: stderr.into(),
                stdout_truncated: false,
                stderr_truncated: false,
            }),
        }
    }

    #[test]
    fn real_agent_failures_get_the_reason_a_person_can_act_on() {
        // Messages copied from the vendors' own CLIs on a signed-out machine.
        for (stderr, expected) in [
            (
                "No auth type is selected. Please configure an auth type",
                WriterUnavailable::SignedOut,
            ),
            (
                "error: failed to run prompt: No model configured. Run `kimi` and use /login",
                WriterUnavailable::SignedOut,
            ),
            (
                "hermes -z: agent failed: No access token found for Nous Portal login.",
                WriterUnavailable::SignedOut,
            ),
            (
                "Error: You have insufficient credits to make this request.",
                WriterUnavailable::NoCredits,
            ),
            (
                "Error during execution: Exec failed",
                WriterUnavailable::Failed,
            ),
        ] {
            assert_eq!(
                from_process_failure(&failure(ProcessFailureKind::Exit, stderr)),
                expected,
                "{stderr}"
            );
        }
    }

    #[test]
    fn unrelated_text_that_shares_a_word_is_not_mistaken_for_a_cause() {
        for stderr in [
            "Error: you are already signed in, but the model returned an empty reply",
            "failed to parse: the story mentions a quota of 5 and a login page",
            "connection reset by peer",
        ] {
            assert_eq!(
                from_process_failure(&failure(ProcessFailureKind::Exit, stderr)),
                WriterUnavailable::Failed,
                "{stderr}"
            );
        }
    }

    #[test]
    fn echoed_story_text_on_stdout_is_ignored_when_stderr_has_the_error() {
        let mut echoed = failure(ProcessFailureKind::Exit, "boom");
        echoed.output.as_mut().unwrap().stdout = "the user hit 'insufficient credits'".into();
        assert_eq!(from_process_failure(&echoed), WriterUnavailable::Failed);
    }

    #[test]
    fn timeouts_and_spawn_failures_are_named_and_the_rest_is_a_plain_failure() {
        for (kind, expected) in [
            (
                ProcessFailureKind::InactivityTimeout,
                WriterUnavailable::TimedOut,
            ),
            (ProcessFailureKind::HardTimeout, WriterUnavailable::TimedOut),
            (ProcessFailureKind::Spawn, WriterUnavailable::NotInstalled),
            (ProcessFailureKind::Cancelled, WriterUnavailable::Failed),
        ] {
            assert_eq!(from_process_failure(&failure(kind, "")), expected);
        }
        let no_output = ProcessFailure {
            kind: ProcessFailureKind::Exit,
            error: Box::new(ServiceError::internal()),
            output: None,
        };
        assert_eq!(from_process_failure(&no_output), WriterUnavailable::Failed);
    }

    #[test]
    fn terminal_resolution_errors_map_to_the_setting_the_person_can_change() {
        for (reason, expected) in [
            (REASON_DISABLED, WriterUnavailable::Disabled),
            (REASON_NOT_FOUND, WriterUnavailable::NotInstalled),
            (REASON_NO_HEADLESS, WriterUnavailable::Unsupported),
            (REASON_UNSUPPORTED_PLATFORM, WriterUnavailable::Unsupported),
            ("internal", WriterUnavailable::Failed),
        ] {
            assert_eq!(from_terminal_resolution(&agent_error(reason)), expected);
        }
        assert_eq!(
            from_terminal_resolution(&ServiceError::internal()),
            WriterUnavailable::Failed
        );
    }
}
