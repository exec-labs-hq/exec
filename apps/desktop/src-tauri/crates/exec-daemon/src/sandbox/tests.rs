//! Unit tests for Rootless Podman preflight, isolated git clone, and bounded patch export.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use exec_domain::common::bounded_command::run_bounded;
use exec_domain::sessions::worker::CancelToken;
use exec_domain::store::Store;

use super::settlement::{settle_outputs, SandboxOutputs};

use crate::sandbox::preflight::{verify_with_probe, PreflightProbe, VerifiedSandboxImage};
use crate::sandbox::workspace::{
    export_bounded_patch, materialize_isolated_clone, verify_isolated_clone, PatchExportOutcome,
};

const FIXTURE_IMAGE_ID: &str = "abcd0123abcd0123abcd0123abcd0123abcd0123abcd0123abcd0123abcd0123";

struct FakeProbe {
    expected_image_ref: &'static str,
    info_json: Result<String, String>,
    subids: bool,
    image_id: Result<String, String>,
}

impl PreflightProbe for FakeProbe {
    fn podman_info_json(&self) -> Result<String, String> {
        self.info_json.clone()
    }
    fn host_subids_configured(&self) -> bool {
        self.subids
    }
    fn inspect_image_id(&self, image_ref: &str) -> Result<String, String> {
        assert_eq!(image_ref, self.expected_image_ref);
        self.image_id.clone()
    }
}

fn rootless_probe(expected_image_ref: &'static str, image_id: Result<String, String>) -> FakeProbe {
    FakeProbe {
        expected_image_ref,
        info_json: Ok(
            r#"{"host":{"security":{"rootless":true},"idMappings":{"uidmap":[1],"gidmap":[1]}}}"#
                .into(),
        ),
        subids: true,
        image_id,
    }
}

pub(super) fn verified_fixture_image() -> VerifiedSandboxImage {
    let probe = rootless_probe(FIXTURE_IMAGE_ID, Ok(FIXTURE_IMAGE_ID.into()));
    verify_with_probe("ubuntu-24.04-v1", Some(FIXTURE_IMAGE_ID), &probe).unwrap()
}

#[test]
fn preflight_fails_closed_when_rootful_missing_subids_or_missing_image() {
    let rootful = FakeProbe {
        expected_image_ref: FIXTURE_IMAGE_ID,
        info_json: Ok(
            r#"{"host":{"security":{"rootless":false},"idMappings":{"uidmap":[1],"gidmap":[1]}}}"#
                .into(),
        ),
        subids: true,
        image_id: Ok("sha256:abcdef0123456789".into()),
    };
    let err = verify_with_probe("ubuntu-24.04-v1", Some(FIXTURE_IMAGE_ID), &rootful).unwrap_err();
    assert!(err.to_string().starts_with("sandbox_unavailable:"));

    let no_subids = FakeProbe {
        expected_image_ref: FIXTURE_IMAGE_ID,
        info_json: Ok(
            r#"{"host":{"security":{"rootless":true},"idMappings":{"uidmap":[],"gidmap":[]}}}"#
                .into(),
        ),
        subids: false,
        image_id: Ok("sha256:abcdef0123456789".into()),
    };
    assert!(
        verify_with_probe("ubuntu-24.04-v1", Some(FIXTURE_IMAGE_ID), &no_subids)
            .unwrap_err()
            .to_string()
            .contains("subuid")
    );

    let missing_img = rootless_probe(FIXTURE_IMAGE_ID, Err("image not known".into()));
    assert!(verify_with_probe("ubuntu-24.04-v1", Some(FIXTURE_IMAGE_ID), &missing_img).is_err());
}

#[test]
fn preflight_rejects_abbreviated_image_id() {
    let probe = rootless_probe(FIXTURE_IMAGE_ID, Ok("abcdef0123456789abcdef".into()));
    assert!(verify_with_probe("ubuntu-24.04-v1", Some(FIXTURE_IMAGE_ID), &probe).is_err());
}

#[test]
fn preflight_resolves_default_image_to_a_full_id() {
    let probe = rootless_probe(
        "localhost/exec-sandbox-ubuntu24:v1",
        Ok(FIXTURE_IMAGE_ID.into()),
    );
    let actual = verify_with_probe("ubuntu-24.04-v1", None, &probe).unwrap();
    assert_eq!(actual.id(), FIXTURE_IMAGE_ID);
}

#[test]
fn preflight_verifies_the_configured_image_pin_without_fallback() {
    let probe = rootless_probe(FIXTURE_IMAGE_ID, Ok(FIXTURE_IMAGE_ID.into()));
    for invalid in [Some(""), Some("exec-sandbox-ubuntu24:v1"), Some("abcd0123")] {
        assert!(verify_with_probe("ubuntu-24.04-v1", invalid, &probe).is_err());
    }
    let mismatch = rootless_probe(FIXTURE_IMAGE_ID, Ok("0".repeat(64)));
    assert!(verify_with_probe("ubuntu-24.04-v1", Some(FIXTURE_IMAGE_ID), &mismatch).is_err());

    let digest = format!("sha256:{FIXTURE_IMAGE_ID}");
    let probe = rootless_probe(FIXTURE_IMAGE_ID, Ok(digest.clone()));
    let actual = verify_with_probe("exec-sandbox-ubuntu24:v1", Some(&digest), &probe).unwrap();
    assert_eq!(actual.id(), FIXTURE_IMAGE_ID);
    assert_eq!(actual.digest(), digest);
}

pub(super) fn fixture_repository(directory: &Path) -> (PathBuf, String) {
    let repo = directory.join("origin-repo");
    std::fs::create_dir_all(&repo).unwrap();
    let git = |cwd: &Path, args: &[&str]| {
        let mut c = Command::new("git");
        c.current_dir(cwd).args(args);
        assert!(run_bounded(c, Duration::from_secs(10), 65536)
            .unwrap()
            .is_success());
    };
    git(&repo, &["init", "-b", "main"]);
    git(&repo, &["config", "user.email", "test@exec.dev"]);
    git(&repo, &["config", "user.name", "Exec Test"]);
    std::fs::write(repo.join("README.md"), "initial\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "init"]);

    let mut rev = Command::new("git");
    rev.current_dir(&repo).args(["rev-parse", "HEAD"]);
    let sha = String::from_utf8_lossy(
        &run_bounded(rev, Duration::from_secs(5), 4096)
            .unwrap()
            .stdout,
    )
    .trim()
    .to_owned();

    (repo, sha)
}

#[test]
fn isolated_clone_has_standalone_git_no_alternates_and_exports_bounded_patch() {
    let dir = sandbox_tempdir();
    let (repo, sha) = fixture_repository(dir.path());
    let scratch_ws = dir.path().join("scratch/run-1/workspace");
    materialize_isolated_clone(
        &repo,
        &scratch_ws,
        "l123456789ab",
        &sha,
        &CancelToken::default(),
    )
    .unwrap();
    assert!(verify_isolated_clone(&scratch_ws, "l123456789ab", &sha));
    assert!(scratch_ws.join(".git").is_dir());
    assert!(!scratch_ws.join(".git/objects/info/alternates").exists());
    let git_cfg = std::fs::read_to_string(scratch_ws.join(".git/config")).unwrap();
    assert!(!git_cfg.contains(repo.to_str().unwrap()));

    let exports = dir.path().join("exports");
    assert_eq!(
        export_bounded_patch(&scratch_ws, &exports, "run-1").unwrap(),
        PatchExportOutcome::Clean
    );

    std::fs::write(scratch_ws.join("README.md"), "updated\n").unwrap();
    std::fs::write(scratch_ws.join("new_file.txt"), "created inside sandbox\n").unwrap();
    match export_bounded_patch(&scratch_ws, &exports, "run-1").unwrap() {
        PatchExportOutcome::Exported(p) => {
            let patch = std::fs::read_to_string(p).unwrap();
            assert!(patch.contains("+updated"));
            assert!(patch.contains("new_file.txt"));
        }
        other => panic!("unexpected export outcome: {other:?}"),
    }
}

fn fixture_run(path: &Path) -> Store {
    let store = Store::open_in_memory().unwrap();
    {
        let conn = store.lock_connection().unwrap();
        conn.execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','a@example.test',1,1);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local',?1,'main',1,1)",
            [path.to_str().unwrap()],
        ).unwrap();
        conn.execute_batch(
            "INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,time_limit_seconds,created_at_ms,updated_at_ms)
               VALUES('loop-1','user-1','','repo-1','test','Test','Check outputs',60,1,1);
             INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                              phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,
                              pursuit_id,isolation_mode,sandbox_export_state)
               VALUES('run-1','loop-1',1,'user-1','','repo-1',1,'manual','settled','succeeded','b',60,1,1,1,
                      'run-1','sandbox_per_run','pending');",
        ).unwrap();
    }
    store
}

#[test]
fn failed_sandbox_export_retains_workspace_and_records_recovery() {
    let dir = sandbox_tempdir();
    let (repo, sha) = fixture_repository(dir.path());
    let store = fixture_run(&repo);
    let scratch_dir = dir.path().join("sandbox-scratch/run-1");
    let workspace = scratch_dir.join("workspace");
    materialize_isolated_clone(&repo, &workspace, "run-1", &sha, &CancelToken::default()).unwrap();
    std::fs::write(workspace.join("README.md"), "preserve this update\n").unwrap();

    let blocked_output = dir.path().join("exports");
    std::fs::write(&blocked_output, "This is a file.").unwrap();
    let settle = |exports: &Path| {
        settle_outputs(
            &store,
            exports,
            "conv-1",
            SandboxOutputs {
                user_id: "user-1",
                run_id: "run-1",
                scratch_dir: &scratch_dir,
                workspace: &workspace,
                repository: Some(&repo),
            },
            true,
            true,
            2,
        )
    };
    settle(&blocked_output);

    assert_eq!(
        std::fs::read_to_string(workspace.join("README.md")).unwrap(),
        "preserve this update\n"
    );
    let run = store
        .loop_run_page("user-1", "loop-1", "run-1", 3)
        .unwrap()
        .unwrap();
    assert_eq!(run.run.sandbox_export_state.as_deref(), Some("failed"));
    assert!(run.events.iter().any(|event| event.code.as_deref()
        == Some("sandbox_recovery_retained")
        && event.text.contains("sandbox-scratch/run-1/workspace")));

    settle(&dir.path().join("available-exports"));
    assert!(workspace.join("README.md").is_file());
}

#[test]
fn sandbox_export_uses_host_baseline_after_checkout_metadata_is_removed() {
    let dir = sandbox_tempdir();
    let (repo, sha) = fixture_repository(dir.path());
    let workspace = dir.path().join("scratch/run-1/workspace");
    materialize_isolated_clone(&repo, &workspace, "run-1", &sha, &CancelToken::default()).unwrap();
    std::fs::remove_dir_all(workspace.join(".git")).unwrap();
    std::fs::write(workspace.join("README.md"), "export this update\n").unwrap();

    let result = export_bounded_patch(&workspace, &dir.path().join("exports"), "run-1").unwrap();
    let PatchExportOutcome::Exported(path) = result else {
        panic!("unexpected export: {result:?}");
    };
    assert!(std::fs::read_to_string(path)
        .unwrap()
        .contains("+export this update"));
}

pub(super) fn sandbox_tempdir() -> tempfile::TempDir {
    tempfile::tempdir_in(std::env::temp_dir().canonicalize().unwrap()).unwrap()
}
