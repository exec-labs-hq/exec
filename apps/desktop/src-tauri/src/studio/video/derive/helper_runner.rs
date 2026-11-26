//! Real `exec-media derive` runner backed by `studio::video::helper`.
use std::path::PathBuf;

use serde_json::json;

use super::queue::{DeriveFuture, DeriveJob, DeriveRunError, DeriveRunner};
use super::store::{ensure_derived_hash_dir, recipe_output_path, recipe_status, DeriveState};
use crate::studio::file_io;
use crate::studio::video::helper::{
    resolve_helper_binary, run_helper, HelperConfig, HelperError, HelperMode,
};
use crate::studio::video::job::cancel::CancelToken;

pub struct HelperDeriveRunner {
    app_data_dir: PathBuf,
}

impl HelperDeriveRunner {
    pub fn new(app_data_dir: PathBuf) -> Self {
        Self { app_data_dir }
    }
}

impl DeriveRunner for HelperDeriveRunner {
    fn run(&self, job: &DeriveJob, cancel: CancelToken) -> DeriveFuture {
        let app_data_dir = self.app_data_dir.clone();
        let job = job.clone();
        Box::pin(async move {
            let executable = resolve_helper_binary().map_err(|err| DeriveRunError {
                stderr_tail: format!("{err:?}"),
            })?;
            let out_dir =
                ensure_derived_hash_dir(&job.derived_root, &job.hash, false).map_err(|err| {
                    DeriveRunError {
                        stderr_tail: err.to_string(),
                    }
                })?;
            let out_path = recipe_output_path(&job.derived_root, &job.hash, job.recipe);
            let source_meta = job
                .source_path
                .symlink_metadata()
                .map_err(|err| DeriveRunError {
                    stderr_tail: err.to_string(),
                })?;
            if !source_meta.is_file() || source_meta.file_type().is_symlink() {
                return Err(DeriveRunError {
                    stderr_tail: "media source is not a regular file".into(),
                });
            }
            let source_parent = job.source_path.parent().ok_or_else(|| DeriveRunError {
                stderr_tail: "missing media source directory".into(),
            })?;
            let source_root =
                file_io::directory(source_parent, false).map_err(|_| DeriveRunError {
                    stderr_tail: "invalid media source directory".into(),
                })?;
            let config = HelperConfig::new(executable, app_data_dir);
            let job_id = format!("derive-{}", uuid::Uuid::new_v4());
            let request = json!({
                "v": 1,
                "roots": [source_root.to_string_lossy()],
                "outDir": out_dir.to_string_lossy(),
                "recipe": job.recipe.as_str(),
                "path": job.source_path.to_string_lossy(),
                "out": out_path.to_string_lossy(),
            });
            match run_helper(
                &config,
                &job_id,
                HelperMode::Derive,
                request,
                cancel,
                |_| {},
            )
            .await
            {
                Ok(_) => {
                    if recipe_status(&job.derived_root, &job.hash, job.recipe) == DeriveState::Ready
                    {
                        Ok(())
                    } else {
                        Err(DeriveRunError {
                            stderr_tail: "derive completed without expected output files".into(),
                        })
                    }
                }
                Err(err) => Err(DeriveRunError {
                    stderr_tail: helper_stderr_tail(&err),
                }),
            }
        })
    }
}

fn helper_stderr_tail(err: &HelperError) -> String {
    match err {
        HelperError::HelperReported {
            code,
            message,
            stderr_tail,
            ..
        } => {
            if stderr_tail.is_empty() {
                format!("{code}: {message}")
            } else {
                stderr_tail.clone()
            }
        }
        HelperError::DeadlineExceeded { stderr_tail, .. }
        | HelperError::Cancelled { stderr_tail }
        | HelperError::StdoutLineLimitExceeded { stderr_tail, .. }
        | HelperError::InvalidResult { stderr_tail, .. }
        | HelperError::ProcessFailed { stderr_tail, .. } => {
            if stderr_tail.is_empty() {
                format!("{err:?}")
            } else {
                stderr_tail.clone()
            }
        }
        HelperError::InvalidJobId | HelperError::Unavailable(_) | HelperError::Io(_) => {
            format!("{err:?}")
        }
    }
}
