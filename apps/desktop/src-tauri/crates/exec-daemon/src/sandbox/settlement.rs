//! Durable Run settlement before deleting a sandbox workspace.

use std::io;
use std::path::Path;

use exec_domain::store::loops::SandboxExportState;
use exec_domain::store::Store;

use super::output_fs::{CopyBudget, Directory};
use super::workspace::{export_bounded_patch, PatchExportOutcome};

const CHECKPOINT_PREFIX: &str = "settlement-started-";

pub(super) struct SandboxOutputs<'a> {
    pub user_id: &'a str,
    pub run_id: &'a str,
    pub scratch_dir: &'a Path,
    pub workspace: &'a Path,
    pub repository: Option<&'a Path>,
}

pub(super) fn settle_outputs(
    store: &Store,
    exports_root: &Path,
    conversation_id: &str,
    outputs: SandboxOutputs<'_>,
    stopped: bool,
    remove_scratch: bool,
    now_ms: i64,
) {
    // A different Run can re-use this directory for the same thread. Any
    // earlier incomplete settlement keeps the scratch directory recoverable.
    let marker = format!("{CHECKPOINT_PREFIX}{}", uuid::Uuid::new_v4());
    let checkpoint = Directory::open(outputs.scratch_dir, false).and_then(|directory| {
        if !directory.write_new(&marker, b"")? {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        Ok(directory)
    });
    let export = if checkpoint.is_err() {
        Err("settlement_checkpoint_failed")
    } else if stopped {
        match export_bounded_patch(outputs.workspace, exports_root, outputs.run_id) {
            Ok(PatchExportOutcome::Truncated) => Err("patch_limit"),
            Ok(PatchExportOutcome::Clean) => Ok(None),
            Ok(PatchExportOutcome::Exported(path)) => path
                .into_os_string()
                .into_string()
                .map(Some)
                .map_err(|_| "patch_path_not_text"),
            Err(_) => Err("patch_write_failed"),
        }
        .and_then(|patch| {
            preserve_studio_outputs(&outputs, exports_root).map_err(|_| "output_copy_failed")?;
            Ok(patch)
        })
    } else {
        Err("container_stop_unconfirmed")
    };
    let settled = match export {
        Ok(patch) => {
            match store.record_run_sandbox_export(
                outputs.user_id,
                outputs.run_id,
                SandboxExportState::Exported,
                patch.as_deref(),
                now_ms,
            ) {
                Ok(true) => true,
                Ok(false) | Err(_) => {
                    tracing::warn!(target: "sandbox", code = "export_record_failed", "Retained sandbox workspace");
                    false
                }
            }
        }
        Err(code) => {
            let run_dir = outputs
                .scratch_dir
                .file_name()
                .unwrap_or_default()
                .to_string_lossy();
            let recovery = format!("sandbox-scratch/{run_dir}/workspace");
            let recorded = matches!(
                store.record_failed_run_sandbox_export(
                    outputs.user_id,
                    outputs.run_id,
                    &recovery,
                    now_ms
                ),
                Ok(true)
            );
            tracing::warn!(target: "sandbox", code, recorded, "Retained sandbox workspace");
            false
        }
    };
    if store
        .revoke_conversation_capability(conversation_id, now_ms)
        .is_err()
    {
        tracing::warn!(target: "sandbox", code = "capability_revoke_failed", "Could not revoke sandbox work access");
    }
    if settled {
        let cleanup = checkpoint.and_then(|directory| {
            directory.remove_file(&marker)?;
            if remove_scratch && !directory.has_entry_prefix(CHECKPOINT_PREFIX)? {
                std::fs::remove_dir_all(outputs.scratch_dir)?;
            }
            Ok(())
        });
        if cleanup.is_err() {
            tracing::warn!(target: "sandbox", code = "scratch_cleanup_failed", "Could not clear exported sandbox workspace");
        }
    }
    exec_runtime_metrics::inc(
        exec_runtime_metrics::SSH_SANDBOX_RUNS_TOTAL,
        &[(
            "outcome",
            if settled {
                "completed"
            } else {
                "export_failed"
            },
        )],
    );
}

fn preserve_studio_outputs(outputs: &SandboxOutputs<'_>, exports_root: &Path) -> io::Result<()> {
    let mut budget = CopyBudget::new();
    for kind in ["studio", "memory"] {
        let Some(source) = exec_output(outputs.workspace, kind)? else {
            continue;
        };
        let run = super::safe_path_component(outputs.run_id);
        copy_output(
            &mut budget,
            &source,
            &exports_root.join(format!("{run}-{kind}")),
        )?;
        if let Some(repository) = outputs.repository {
            copy_output(&mut budget, &source, &repository.join(".exec").join(kind))?;
        }
    }
    Ok(())
}

pub(super) fn copy_exec_outputs(source: &Path, destination: &Path) -> io::Result<()> {
    let mut budget = CopyBudget::new();
    for kind in ["studio", "memory"] {
        if let Some(source) = exec_output(source, kind)? {
            copy_output(&mut budget, &source, &destination.join(".exec").join(kind))?;
        }
    }
    Ok(())
}

fn exec_output(workspace: &Path, kind: &str) -> io::Result<Option<Directory>> {
    match Directory::open(&workspace.join(".exec").join(kind), false) {
        Ok(source) => Ok(Some(source)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn copy_output(budget: &mut CopyBudget, source: &Directory, destination: &Path) -> io::Result<()> {
    let destination = Directory::open(destination, true)?;
    budget.copy(source, &destination, false, &|_| false)
}
