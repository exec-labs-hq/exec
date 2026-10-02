//! A terminal coding agent answering through its own one-shot command.
//!
//! The command comes from the curated catalog, never from the renderer or the
//! stored route, and runs with no input stream so an agent that wants a person
//! (a sign-in code, a trust prompt) fails instead of waiting.

use std::path::Path;
use std::sync::Arc;

use exec_domain::common::login_env::login_environment;
use exec_domain::operation::policy::OperationPolicy;
use exec_domain::operation::process::{run, ProcessSpec};
use exec_domain::store::Store;
use exec_domain::terminal_agents::TerminalAgentService;
use exec_memory_protocol::WriterUnavailable;

use super::WRITER_DEADLINE;
use crate::memory::writer_failure;

/// An answer is one small JSON object; anything larger is not one.
const OUTPUT_LIMIT_BYTES: usize = 256 * 1024;

/// Silence and total time share one bound: a print-mode agent says nothing
/// until it has the answer.
const POLICY: OperationPolicy = OperationPolicy {
    inactivity_timeout: WRITER_DEADLINE,
    hard_timeout: WRITER_DEADLINE,
    cancel_grace: std::time::Duration::from_secs(2),
    cleanup_timeout: std::time::Duration::from_secs(5),
};

pub struct TerminalWriter {
    agents: Arc<TerminalAgentService>,
    store: Arc<Store>,
}

impl TerminalWriter {
    pub fn new(agents: Arc<TerminalAgentService>, store: Arc<Store>) -> Self {
        Self { agents, store }
    }

    /// Runs the agent once in `run_directory` and returns its text answer.
    ///
    /// `account_is_current` is asked again right before the story leaves Exec,
    /// because resolving the launch and the login environment can take long
    /// enough for the person to switch accounts.
    pub(super) async fn answer(
        &self,
        user_id: &str,
        run_directory: &Path,
        agent_id: &str,
        prompt: &str,
        account_is_current: impl Fn() -> bool,
    ) -> Result<String, WriterUnavailable> {
        let launch = {
            let (agents, store) = (self.agents.clone(), self.store.clone());
            let (user_id, agent_id, prompt) =
                (user_id.to_owned(), agent_id.to_owned(), prompt.to_owned());
            tokio::task::spawn_blocking(move || {
                agents.resolve_headless_launch(&store, &user_id, &agent_id, &prompt)
            })
            .await
            .map_err(|_| WriterUnavailable::Failed)?
            .map_err(|error| writer_failure::from_terminal_resolution(&error))?
        };
        // Capturing the login environment may start the person's shell once.
        let environment = tokio::task::spawn_blocking(|| {
            let login = login_environment();
            let variables: Vec<(String, String)> = login
                .child_variables()
                .map(|(name, value)| (name.to_owned(), value.to_owned()))
                .collect();
            (variables, login.child_path())
        })
        .await
        .map_err(|_| WriterUnavailable::Failed)?;
        if !account_is_current() {
            return Err(WriterUnavailable::AccountChanged);
        }
        let mut spec = ProcessSpec::new(launch.program, POLICY)
            .args(launch.args)
            .cwd(run_directory)
            .output_limit_bytes(OUTPUT_LIMIT_BYTES);
        for (name, value) in environment.0 {
            spec = spec.env(name, value);
        }
        spec = spec.env("PATH", environment.1);
        let output = run(spec, None)
            .await
            .map_err(|failure| writer_failure::from_process_failure(&failure))?;
        let answer = strip_terminal_codes(output.stdout.trim());
        if answer.trim().is_empty() {
            // A clean exit with nothing printed is how some agents report a
            // refusal; their own words say which kind.
            return Err(writer_failure::from_agent_text(&output.stderr)
                .unwrap_or(WriterUnavailable::Failed));
        }
        Ok(answer)
    }
}

/// Drops the color and cursor sequences some agents print even without a
/// terminal, which would otherwise end up inside the JSON answer.
fn strip_terminal_codes(text: &str) -> String {
    let mut clean = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(character) = chars.next() {
        if character != '\u{1b}' {
            clean.push(character);
            continue;
        }
        match chars.peek() {
            // CSI: parameters, then one final byte in @..~.
            Some('[') => {
                chars.next();
                for next in chars.by_ref() {
                    if ('@'..='~').contains(&next) {
                        break;
                    }
                }
            }
            // OSC: ends at BEL or ESC \.
            Some(']') => {
                chars.next();
                while let Some(next) = chars.next() {
                    if next == '\u{7}' {
                        break;
                    }
                    if next == '\u{1b}' {
                        chars.next();
                        break;
                    }
                }
            }
            _ => {
                chars.next();
            }
        }
    }
    clean
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn color_and_title_sequences_are_removed_and_text_is_kept() {
        let noisy = "\u{1b}[1;32m{\"ok\":true}\u{1b}[0m\u{1b}]0;title\u{7}";
        assert_eq!(strip_terminal_codes(noisy), "{\"ok\":true}");
        assert_eq!(strip_terminal_codes("plain {\"a\":1}"), "plain {\"a\":1}");
        assert_eq!(strip_terminal_codes("trailing\u{1b}"), "trailing");
    }
}
