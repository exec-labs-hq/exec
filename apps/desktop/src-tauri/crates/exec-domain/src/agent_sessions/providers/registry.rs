use super::{antigravity, claude_code, codex, droid, opencode, pi, SessionSourceAdapter};

/// Every adapter compiled into this build.
///
/// OpenCode is included for its Managed identity and its join with Exec
/// conversations. Its sessions are read by the index from its SQLite database,
/// not by the transcript-file walk.
pub fn adapters() -> &'static [&'static dyn SessionSourceAdapter] {
    &[
        &codex::CodexSource,
        &claude_code::ClaudeCodeSource,
        &pi::PiSource,
        &droid::DroidSource,
        &opencode::OpenCodeSource,
        &antigravity::AntigravitySource,
    ]
}

pub fn adapter(provider_id: &str) -> Option<&'static dyn SessionSourceAdapter> {
    adapters()
        .iter()
        .copied()
        .find(|adapter| adapter.provider_id() == provider_id)
}
