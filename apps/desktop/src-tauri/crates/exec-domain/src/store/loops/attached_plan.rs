//! Attach an existing owned Plan into a newly prepared Loop workspace.
use super::super::Store;
use crate::auth_session::AuthSessionPort;
use crate::exec::plan::scan::read_plan_file;
use crate::exec::plan::{PlanDocument, MAX_FILES_PER_FOLDER};
use crate::exec::{fsync_dir, resolve_exec_directory};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

const UNAVAILABLE: &str = "The selected plan is unavailable.";

impl Store {
    pub fn validate_loop_plan(
        &self,
        user: &str,
        repository: &str,
        folder: &str,
    ) -> Result<(), String> {
        let text = self
            .plan_file(user, repository, folder, "plan.md")
            .map_err(|_| UNAVAILABLE)?;
        PlanDocument::parse(folder, "plan.md", &text).map_err(|_| UNAVAILABLE)?;
        Ok(())
    }

    /// Existing valid files retain the agent's progress across resumed Runs.
    /// Source reads are bounded and authorized by the same Plan Board APIs.
    pub fn attach_loop_plan(
        &self,
        user: &str,
        thread_id: &str,
        folder: &str,
        accounts: &dyn AuthSessionPort,
    ) -> Result<(), String> {
        let lease = accounts
            .require(user)
            .map_err(|_| "Active account unavailable.")?;
        let thread = self.thread(user, thread_id)?.ok_or(UNAVAILABLE)?;
        let repository = thread.repository_id.as_deref().ok_or(UNAVAILABLE)?;
        self.repository(user, repository)?.ok_or(UNAVAILABLE)?;
        let root = Path::new(&thread.worktree_path);
        // A resumed session already has its authoritative working copy.
        if let Ok(directory) =
            resolve_exec_directory(root, &[".exec", "plans", folder], false, UNAVAILABLE)
        {
            if let Ok(text) = read_plan_file(&directory, "plan.md") {
                if PlanDocument::parse(folder, "plan.md", &text).is_ok() {
                    accounts
                        .validate(&lease)
                        .map_err(|_| "Active account changed.")?;
                    return Ok(());
                }
            }
        }
        self.validate_loop_plan(user, repository, folder)?;
        let board = self.plan_board(user, repository).map_err(|_| UNAVAILABLE)?;
        let plan = board
            .items
            .iter()
            .find(|plan| plan.folder == folder && plan.invalid_reason.is_none())
            .ok_or(UNAVAILABLE)?;
        if plan.files.len() > MAX_FILES_PER_FOLDER {
            return Err(UNAVAILABLE.into());
        }
        let files = plan
            .files
            .iter()
            .map(|file| {
                self.plan_file(user, repository, folder, &file.name)
                    .map(|text| (file.name.clone(), text))
                    .map_err(|_| UNAVAILABLE.to_string())
            })
            .collect::<Result<Vec<_>, _>>()?;
        accounts
            .validate(&lease)
            .map_err(|_| "Active account changed.")?;
        let directory =
            resolve_exec_directory(root, &[".exec", "plans", folder], true, UNAVAILABLE)
                .map_err(|_| UNAVAILABLE)?;
        for (name, text) in files {
            accounts
                .validate(&lease)
                .map_err(|_| "Active account changed.")?;
            let path = directory.join(name);
            if let Ok(metadata) = fs::symlink_metadata(&path) {
                if metadata.file_type().is_symlink() || !metadata.is_file() {
                    return Err(UNAVAILABLE.into());
                }
                continue;
            }
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)
                .map_err(|_| UNAVAILABLE)?;
            file.write_all(text.as_bytes()).map_err(|_| UNAVAILABLE)?;
            file.sync_all().map_err(|_| UNAVAILABLE)?;
        }
        fsync_dir(&directory).map_err(|_| UNAVAILABLE)?;
        let text = read_plan_file(&directory, "plan.md").map_err(|_| UNAVAILABLE)?;
        PlanDocument::parse(folder, "plan.md", &text).map_err(|_| UNAVAILABLE)?;
        Ok(())
    }
}
