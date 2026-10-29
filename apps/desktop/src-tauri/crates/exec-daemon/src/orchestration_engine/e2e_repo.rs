//! A real git parent worktree with committed, uncommitted, and untracked workspace state.

use std::path::{Path, PathBuf};
use std::process::Command;

use exec_domain::paths::{allocate_worktree_path, VisibleRoots};

pub(super) const LIB_V1: &str = "pub fn answer() -> u32 {\n    1\n}\n";

pub(super) fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

pub(super) fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .args(["-c", "user.name=T", "-c", "user.email=t@t"])
        .args(args)
        .output()
        .expect("git runs");
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

/// A parent worktree with committed sources, an uncommitted edit, and untracked workspace state.
pub(super) fn init_parent(roots: &VisibleRoots) -> PathBuf {
    let path = allocate_worktree_path(roots, "demo-repo", "12345678", "thread-root");
    std::fs::create_dir_all(&path).unwrap();
    git(&path, &["init", "-q"]);
    write(&path.join("src/lib.rs"), LIB_V1);
    write(&path.join("package.json"), "{\"name\":\"demo\"}\n");
    write(&path.join(".gitignore"), ".env*\n");
    git(&path, &["add", "-A"]);
    git(&path, &["commit", "-q", "-m", "init"]);
    write(
        &path.join("src/lib.rs"),
        &format!("{LIB_V1}// parent edit\n"),
    );
    for (file, text) in [
        (".exec/plans/PLAN-1-demo/plan.md", "# plan\n"),
        ("canvases/hero/canvas.json", "{\"v\":1}\n"),
        (".exec/canvases/hero/versions.json", "[]\n"),
        ("artifacts/bench/index.html", "<p>v1</p>\n"),
        (".exec/artifacts/bench/versions.json", "[]\n"),
        (".env.local", "KEY=1\n"),
    ] {
        write(&path.join(file), text);
    }
    path
}
