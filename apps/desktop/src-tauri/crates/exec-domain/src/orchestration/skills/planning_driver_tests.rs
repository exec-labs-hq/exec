//! The planning driver against the shared plan fixtures and its layout rules.
//!
//! Command and gate behavior lives in `planning_driver_flow_tests`.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use tempfile::TempDir;

use super::publish_planner_guide;

pub(super) const FOLDER: &str = "EXE-42-port-config";

/// A throwaway worktree with the skill published and one empty plan folder.
pub(super) struct Sandbox {
    _guard: TempDir,
    pub root: PathBuf,
}

impl Sandbox {
    pub fn new() -> Self {
        let guard = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(guard.path()).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::create_dir_all(root.join(".exec/plans").join(FOLDER)).unwrap();
        publish_planner_guide(&root).unwrap();
        Self {
            _guard: guard,
            root,
        }
    }

    pub fn dir(&self) -> PathBuf {
        self.root.join(".exec/plans").join(FOLDER)
    }

    pub fn write(&self, name: &str, text: &str) {
        fs::write(self.dir().join(name), text).unwrap();
    }

    pub fn read(&self, name: &str) -> String {
        fs::read_to_string(self.dir().join(name)).unwrap()
    }

    pub fn run_in(&self, plan_dir: &Path, args: &[&str]) -> Output {
        Command::new("python3")
            .arg(
                self.root
                    .join(".agents/skills/exec-planner-guide/planning-driver.py"),
            )
            .args(args)
            .current_dir(&self.root)
            .env("EXEC_PLANNING_DIR", plan_dir)
            .output()
            .unwrap()
    }

    pub fn run(&self, args: &[&str]) -> Output {
        self.run_in(&self.dir(), args)
    }

    /// Run a command that must succeed; return its stdout.
    pub fn ok(&self, args: &[&str]) -> String {
        let output = self.run(args);
        assert!(output.status.success(), "{args:?}: {output:?}");
        String::from_utf8(output.stdout).unwrap()
    }

    /// Run a command that must fail with exit 2; return its stderr.
    pub fn err(&self, args: &[&str]) -> String {
        let output = self.run(args);
        assert_eq!(output.status.code(), Some(2), "{args:?}: {output:?}");
        String::from_utf8(output.stderr).unwrap()
    }
}

fn fixtures(kind: &str) -> Vec<(String, String, String)> {
    let directory = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src/exec/plan/fixtures")
        .join(kind);
    let mut found: Vec<_> = fs::read_dir(directory)
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_str().unwrap().to_string();
            let (case, file) = name.split_once("--").unwrap();
            let text = fs::read_to_string(&path).unwrap();
            (case.to_string(), file.to_string(), text)
        })
        .collect();
    found.sort();
    found
}

/// A fixture folder is `EXE-42-fixture`, the folder the Rust tests also use.
fn fixture_sandbox() -> Sandbox {
    let sandbox = Sandbox::new();
    fs::remove_dir_all(sandbox.dir()).unwrap();
    fs::create_dir_all(sandbox.root.join(".exec/plans/EXE-42-fixture")).unwrap();
    sandbox
}

#[cfg(unix)]
#[test]
fn driver_and_rust_agree_on_every_shared_fixture() {
    let sandbox = fixture_sandbox();
    let dir = sandbox.root.join(".exec/plans/EXE-42-fixture");
    let canned = fixtures("valid")
        .into_iter()
        .find(|(case, _, _)| case == "feature-planned")
        .unwrap()
        .2;
    for (kind, expect_valid) in [("valid", true), ("invalid", false)] {
        for (case, file, text) in fixtures(kind) {
            for entry in fs::read_dir(&dir).unwrap() {
                fs::remove_file(entry.unwrap().path()).unwrap();
            }
            let (expected, body) = match text.split_once('\n') {
                Some((first, rest)) if !expect_valid => (
                    first
                        .strip_prefix("<!-- expect: ")
                        .and_then(|code| code.strip_suffix(" -->"))
                        .unwrap()
                        .to_string(),
                    rest.to_string(),
                ),
                _ => (String::new(), text),
            };
            fs::write(dir.join("plan.md"), &canned).unwrap();
            fs::write(dir.join(&file), &body).unwrap();
            let output = sandbox.run_in(&dir, &["validate", "--grammar-only"]);
            let stderr = String::from_utf8_lossy(&output.stderr);
            if expect_valid {
                assert!(output.status.success(), "{case}: {stderr}");
            } else {
                assert_eq!(output.status.code(), Some(2), "{case}");
                assert!(
                    stderr.contains(&format!("{file}: {expected}:")),
                    "{case}: wanted {expected}, got {stderr}"
                );
            }
        }
    }
}

#[cfg(unix)]
#[test]
fn driver_refuses_a_directory_that_is_not_a_plan_folder_of_this_worktree() {
    use std::os::unix::fs::symlink;

    let sandbox = Sandbox::new();
    let other = tempfile::tempdir().unwrap();
    let outside = fs::canonicalize(other.path())
        .unwrap()
        .join(".exec/plans")
        .join(FOLDER);
    fs::create_dir_all(&outside).unwrap();
    for bad in [
        outside.clone(),
        sandbox.root.join(".exec/loops/x/runs/r/planning"),
        sandbox.root.join(".exec/plans/not-a-key"),
        sandbox.root.join(".exec/plans").join(FOLDER).join(".."),
        PathBuf::from("relative/.exec/plans/EXE-1-x"),
    ] {
        let output = sandbox.run_in(&bad, &["init"]);
        assert_eq!(output.status.code(), Some(2), "{bad:?}");
    }

    let redirected = sandbox.root.join(".exec/redirected");
    fs::rename(sandbox.root.join(".exec/plans"), &redirected).unwrap();
    symlink(&redirected, sandbox.root.join(".exec/plans")).unwrap();
    assert_eq!(sandbox.run(&["init"]).status.code(), Some(2));
}

#[cfg(unix)]
#[test]
fn driver_refuses_a_linked_plan_file_and_never_follows_it() {
    use std::os::unix::fs::symlink;

    let sandbox = Sandbox::new();
    sandbox.write("request.md", "request\n");
    let outside = sandbox.root.join("outside.md");
    fs::write(&outside, "outside").unwrap();
    symlink(&outside, sandbox.dir().join("plan.md")).unwrap();

    assert!(sandbox.err(&["init"]).contains("unsafe file"));
    assert!(sandbox.err(&["status"]).contains("unsafe file"));
    assert_eq!(fs::read_to_string(&outside).unwrap(), "outside");
}

#[cfg(unix)]
#[test]
fn running_the_driver_leaves_the_published_skill_directory_unchanged() {
    let sandbox = Sandbox::new();
    let skill = sandbox.root.join(".agents/skills/exec-planner-guide");
    let before = fs::read_dir(&skill).unwrap().count();
    sandbox.write("request.md", "request\n");
    sandbox.ok(&["status"]);
    sandbox.err(&["validate"]);
    assert_eq!(fs::read_dir(&skill).unwrap().count(), before);
    assert!(!skill.join("__pycache__").exists());
}

#[test]
fn every_template_renders_a_valid_header_for_the_rust_parser() {
    use crate::exec::plan::PlanDocument;

    use crate::exec::plan::templates::{
        render, HeaderValues, DECISION_TEMPLATE, DESIGN_PRD_TEMPLATE, PLAN_TEMPLATE,
        TECHNICAL_PRD_TEMPLATE,
    };
    for (name, template, kind) in [
        ("plan.md", PLAN_TEMPLATE, "feature"),
        (
            "technical-prd-01-x.md",
            TECHNICAL_PRD_TEMPLATE,
            "technical-prd",
        ),
        ("design-prd-01-x.md", DESIGN_PRD_TEMPLATE, "design-prd"),
        ("decision-x.md", DECISION_TEMPLATE, "decision"),
    ] {
        let text = render(
            template,
            &HeaderValues {
                id: "EXE-42",
                kind,
                title: "Title",
                summary: "Summary",
                updated: "2026-10-02T14:02:00Z",
            },
        );
        PlanDocument::parse("EXE-42-x", name, &text)
            .unwrap_or_else(|error| panic!("{name}: {error}"));
    }
}
