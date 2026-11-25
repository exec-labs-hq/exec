//! The production still pipeline as the launch proof drives it.
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::video_launch_proof_rig::{near, rgb, samples, Rig, REVISED_BG};
use crate::studio::{
    deadline::Deadline,
    video::scene_still::{render_scene_still, SceneStillRequest},
};

impl Rig<'_> {
    /// The production still pipeline: real capture, install, register and board link on the host.
    pub(super) async fn scene_still(
        &self,
        project_dir: &Path,
        scene_id: &str,
        revision: &str,
        at_f: u64,
    ) -> Result<Value, ServiceError> {
        render_scene_still(
            SceneStillRequest {
                config: &self.cfg,
                jobs: &self.jobs,
                project_id: &self.project_id,
                project_directory: project_dir,
                client_id: "e2e-client",
                actor: "person:e2e",
                local_epoch: 1,
                scene_id,
                expected_revision: revision,
                at_f,
                deadline: Deadline(Instant::now() + Duration::from_secs(40)),
            },
            |op, body| self.fx.host_call(op, body),
            || async { Ok(()) },
            |_, _| Err(ServiceError::new("not_found", "no file media", false)),
        )
        .await
    }

    /// Refused requests change nothing; the accepted one is captured, stored, linked, and returned with its pixels.
    pub(super) async fn still_round_trip(
        &self,
        project_dir: &Path,
        stale_revision: &str,
        revision: &str,
        at_f: u64,
    ) -> (Value, [[u8; 3]; 3]) {
        let files = file_count(&project_dir.join("media"));
        let old = self
            .scene_still(project_dir, "s3", stale_revision, at_f)
            .await
            .expect_err("stale revision");
        assert_eq!(old.code, "scene_changed");
        assert_eq!(
            file_count(&project_dir.join("media")),
            files,
            "a stale request leaves no file"
        );
        assert!(
            self.scene_still(project_dir, "s3", revision, 10)
                .await
                .is_err(),
            "frame outside the scene"
        );
        let still = self
            .scene_still(project_dir, "s3", revision, at_f)
            .await
            .expect("production still");
        let stored = samples(&still_path(project_dir, &still));
        assert!(
            near(stored, rgb(REVISED_BG)),
            "stored still shows the revised scene: {stored:?}"
        );
        (still, stored)
    }
}

/// How many files are under `dir`, to show a refused still published nothing.
pub(super) fn file_count(dir: &Path) -> usize {
    fs::read_dir(dir).map_or(0, |entries| {
        entries
            .flatten()
            .map(|e| {
                if e.path().is_dir() {
                    file_count(&e.path())
                } else {
                    1
                }
            })
            .sum()
    })
}

pub(super) fn still_path(project_dir: &Path, still: &Value) -> std::path::PathBuf {
    let hash = still["hash"].as_str().unwrap();
    project_dir
        .join("media")
        .join(&hash[..2])
        .join(format!("{hash}.{}", still["ext"].as_str().unwrap()))
}
