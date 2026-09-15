use super::*;

// ---------------------------------------------------------------------------
// Verification (tier 2)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeResult {
    pub version: Option<String>,
    pub reason: Option<&'static str>,
}

impl ProbeResult {
    pub fn succeeded(&self) -> bool {
        self.reason.is_none()
    }
}

/// Run the non-interactive probe for one program.
///
/// **Blocking.** Callers run this on a blocking worker.
///
/// The probe deliberately gets nothing: no repository directory, no prompt, no
/// PTY, and no Exec-injected credentials.
///
/// ## What a probe does and does not prove
///
/// It proves the program starts and exits cleanly. That is all.
///
/// An earlier version also required the output to contain a version-shaped
/// token, and treated a miss as "Exec found it but could not confirm it works".
/// That claim was not supported: matching `\d+\.\d+` proves neither that this is
/// the right tool nor that its version is compatible, and a vendor who prints
/// `Tool CLI (build a1b2c3)` would have been declared broken while installed
/// and working. Replacing one guess with another - a per-vendor output marker -
/// would have been the same mistake with more places to be wrong, since none of
/// those markers can be verified without running every curated CLI.
///
/// So the version is now **decoration**: extracted when it happens to be there,
/// absent otherwise, and never a reason to call a curated agent unhealthy. What
/// gates a curated agent is tier 1 discovery, which is a fact rather than an
/// inference. What gates a custom agent is that its program started, which is
/// what its owner explicitly asked Exec to check.
pub fn run_probe(program: &Path, args: &[String]) -> ProbeResult {
    let mut command = Command::new(program);
    command.args(args);

    // An empty, private, always-present directory. A repository working
    // directory would let a probe pick up project configuration and behave
    // differently from the same probe run somewhere else.
    command.current_dir(scratch_directory());

    // The agent's own login environment, so a probe resolves the same
    // interpreter and helpers the real launch will.
    let environment = login_environment();
    command.env_clear();
    for (name, value) in environment.child_variables() {
        command.env(name, value);
    }
    command.env("PATH", environment.child_path());

    let output = match run_bounded(command, PROBE_TIMEOUT, PROBE_MAX_OUTPUT_BYTES) {
        Ok(output) => output,
        Err(_) => {
            return ProbeResult {
                version: None,
                reason: Some(REASON_NOT_EXECUTABLE),
            }
        }
    };

    if output.timed_out {
        return ProbeResult {
            version: None,
            reason: Some(REASON_TIMED_OUT),
        };
    }
    if !output.is_success() {
        return ProbeResult {
            version: None,
            reason: Some(REASON_NON_ZERO_EXIT),
        };
    }
    ProbeResult {
        version: extract_version(&output.combined_text()),
        reason: None,
    }
}

fn scratch_directory() -> PathBuf {
    std::env::temp_dir()
}

/// Pull the first version-shaped token out of probe output.
///
/// Only the matched token is kept. The surrounding text can contain a home
/// directory, an account name, or a deprecation notice, and none of that is
/// something Exec should retain or display.
pub fn extract_version(text: &str) -> Option<String> {
    for token in text.split(|c: char| c.is_whitespace() || c == '(' || c == ')' || c == ',') {
        let candidate = token.trim_start_matches('v').trim_matches(|c: char| {
            !c.is_ascii_digit() && c != '.' && !c.is_ascii_alphanumeric() && c != '-'
        });
        let mut parts = candidate.split('.');
        let (Some(major), Some(minor)) = (parts.next(), parts.next()) else {
            continue;
        };
        if !major.is_empty()
            && major.chars().all(|c| c.is_ascii_digit())
            && minor.chars().next().is_some_and(|c| c.is_ascii_digit())
        {
            return Some(candidate.chars().take(64).collect());
        }
    }
    None
}
