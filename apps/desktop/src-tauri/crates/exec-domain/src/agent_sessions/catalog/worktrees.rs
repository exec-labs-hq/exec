use std::path::Path;

use super::super::providers::{ResumeContract, SessionSourceAdapter};
use super::super::repository_match::fingerprint;
use super::super::types::{AgentSessionReason, ResumeAvailability};
use super::types::{RefreshContext, ThreadRef};

/// Whether a discovered provider session can be reopened.
///
/// No worktree gate: every session in this repository family is resumable.
/// A resumed session reopens in its original worktree when Exec still owns it,
/// otherwise in the active worktree the person asked from. Substituting a
/// same-family worktree is safe because the family shares one Git history and
/// the handover names the original directory as untrusted reference, while the
/// current checkout stays authoritative. The renderer still shows
/// `working_copy_label` so the person knows where the session ran.
pub fn resume_availability(
    adapter: &'static dyn SessionSourceAdapter,
    context: &RefreshContext,
) -> (ResumeAvailability, Option<AgentSessionReason>) {
    match adapter.resume() {
        ResumeContract::ManagedAdapter => {
            if !context
                .launchable_managed_resume_providers
                .iter()
                .any(|id| id == adapter.provider_id())
            {
                return (
                    ResumeAvailability::Unavailable,
                    Some(AgentSessionReason::DestinationUnavailable),
                );
            }
            (ResumeAvailability::Available, None)
        }
        ResumeContract::TerminalAgent { curated_agent_id } => {
            if !context
                .launchable_terminal_agents
                .iter()
                .any(|id| id == curated_agent_id)
            {
                return (
                    ResumeAvailability::Unavailable,
                    Some(AgentSessionReason::DestinationUnavailable),
                );
            }
            (ResumeAvailability::Available, None)
        }
    }
}

pub fn directory_identity(path: &Path) -> Option<(u64, u64)> {
    fingerprint(path).map(|print| (print.device, print.inode))
}

pub fn thread_for<'a>(
    path: &Path,
    threads: &'a [(ThreadRef, Option<(u64, u64)>)],
) -> Option<&'a ThreadRef> {
    let identity = directory_identity(path)?;
    threads
        .iter()
        .find(|(_, worktree)| *worktree == Some(identity))
        .map(|(thread, _)| thread)
}

/// The label a row shows when its working copy is not the active one.
///
/// A repository family includes every linked worktree, so a row can belong to a
/// checkout the person is not looking at - and resuming it will modify that
/// checkout, not this one. Saying which one is not a detail.
pub fn label_for_cwd(
    path: &Path,
    identity: Option<(u64, u64)>,
    active: Option<(u64, u64)>,
) -> Option<String> {
    if identity.is_some() && identity == active {
        return None;
    }
    path.file_name()
        .and_then(|name| name.to_str())
        .and_then(super::super::types::sanitize_display_text)
}

pub fn working_copy_label(
    recorded_cwd: Option<&Path>,
    threads: &[(ThreadRef, Option<(u64, u64)>)],
    owning_thread_id: &str,
    active: Option<(u64, u64)>,
) -> Option<String> {
    // An Exec conversation knows its own thread, so its label comes from the
    // thread's worktree rather than from a provider's recorded directory.
    let thread = threads
        .iter()
        .find(|(thread, _)| thread.thread_id == owning_thread_id);
    match thread {
        Some((thread, identity)) => label_for_cwd(&thread.worktree_path, *identity, active),
        None => recorded_cwd.and_then(|path| label_for_cwd(path, None, active)),
    }
}
